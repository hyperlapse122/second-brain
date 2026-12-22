import { env } from "cloudflare:workers";
import { z } from "zod";
import { scopeCovers, type GithubScope } from "../../shared/github.ts";
import { invalid } from "../domain/errors.ts";
import { sha256Hex } from "../lib/crypto.ts";
import { GithubClient, PAGE_SIZE, STREAMS, type GithubItem, type Stream } from "./github-api.ts";
import { githubApp, GithubTokens, REFUSED_REFRESH_READS } from "./github-auth.ts";
import { githubConfigSchema, newGithubConfigSchema } from "./github-config.ts";
import { isBotNoise, noteFor } from "./github-note.ts";
import type { Mirror } from "./mirror.ts";
import { parseOAuthSecret } from "./oauth.ts";
import { QUERIES, UPSERT } from "./query-cost.ts";
import { MAX_ITEMS_PER_RUN, type MailRef, type Provider, type SyncContext, type SyncOutcome } from "./types.ts";

const MINUTE = 60_000;
const LOOKBACK_MS = 14 * 24 * 60 * MINUTE;
/** An item is read once nothing has happened to it for this long, so a busy pull request is one write, not one per comment. */
const QUIET_MS = 30 * MINUTE;
const MAX_PAGES_PER_RUN = 4;
const RECHECKS_PER_RUN = 10;

/** What one run can read. Windows aim for half of it, so a busier stretch still fits. */
const MAX_WINDOW_ITEMS = MAX_PAGES_PER_RUN * PAGE_SIZE;
const TARGET_WINDOW_ITEMS = MAX_WINDOW_ITEMS / 2;

/**
 * Where one search goes on: everything updated before `since` is done. `to` ends the window being read when it is
 * short of now, and `after` is the place inside a single second that holds more items than one run can read.
 */
const markSchema = z.object({ since: z.string(), to: z.string().optional(), after: z.string().optional() });
type Mark = z.infer<typeof markSchema>;
/** One mark per search. The fingerprint names what they were made for: the scope, the account, and where the app is installed. */
const cursorSchema = z.object({ fingerprint: z.string(), issues: markSchema, discussions: markSchema });
type Cursor = z.infer<typeof cursorSchema>;

/** GitHub's own timestamp format, whose texts compare in time order. */
const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const secondsBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 1000;
const plusSeconds = (from: string, seconds: number) => stamp(Date.parse(from) + seconds * 1000);

/**
 * The search for one stream between two times, oldest update first. The discussion search reads `OR` as a word and
 * joins repeated `repo:` and `user:` by itself; the advanced issue search needs the `OR` and parentheses.
 */
export function searchQuery(stream: Stream, scope: GithubScope, since: string, until: string): string {
  const repos = scope.repos.map((ref) => (ref.includes("/") ? `repo:${ref}` : `user:${ref}`));
  const where = stream === "issues" ? `(${repos.join(" OR ")})` : repos.join(" ");
  const who = scope.involvement === "mine" && (stream === "issues" ? "(involves:@me OR review-requested:@me)" : "involves:@me");
  return [where, who, `updated:${since}..${until}`, "sort:updated-asc"].filter(Boolean).join(" ");
}

type GithubMirror = Pick<Mirror, "versions" | "upsert" | "stalest" | "recordPresence">;

interface Run {
  ctx: Omit<SyncContext, "mirror"> & { mirror: GithubMirror };
  client: GithubClient;
  scope: GithubScope;
  until: string;
  pagesLeft: number;
  writesLeft: number;
  tally: { created: number; updated: number; removed: number };
}

/** Brings one item's note up to date. `deferred` means the note changed but this run has no writes left. */
async function writeNote(run: Run, item: GithubItem, known: string | undefined): Promise<"done" | "deferred"> {
  // Bot noise gets no note, but a note that exists is kept true even after the last person's comment is gone.
  if (known === undefined && isBotNoise(item)) return "done";
  const note = noteFor(item);
  const version = await sha256Hex(`${note.title}\n${note.content}`);
  if (known === version) return "done";
  if (run.writesLeft === 0) return "deferred";
  run.writesLeft--;
  const result = await run.ctx.mirror.upsert({ ...note, version }, run.ctx.now);
  if (result === "created" || result === "updated") run.tally[result]++;
  return "done";
}

/** The end of a window from `since` that should hold about `TARGET_WINDOW_ITEMS`, given that `width` seconds held `count`. */
const windowEnd = (since: string, width: number, count: number) => plusSeconds(since, Math.floor((width * TARGET_WINDOW_ITEMS) / Math.max(count, 1)));

/**
 * Reads one time window of a search and writes the notes that changed. The mark passes a window only when this run
 * read all of it, wrote every note that changed, and the window held the same number of items throughout: an item
 * that is updated meanwhile leaves the window and moves the rest up a place, past the next page. The mark never goes
 * by the items' own times: the index orders items by times that can be days older than the ones they show, so a mark
 * taken from an item would skip others. `more` is whether this search may go on in this run.
 */
async function readWindow(run: Run, stream: Stream, mark: Mark): Promise<{ mark: Mark; more: boolean }> {
  const to = mark.to && mark.to < run.until ? mark.to : run.until;
  const width = secondsBetween(mark.since, to);
  const query = searchQuery(stream, run.scope, mark.since, to);
  let after = mark.after;
  let count: number | undefined;
  while (run.pagesLeft > 0) {
    run.pagesLeft--;
    const page = await run.client.search(stream, query, after);
    const tooMany = page.count > MAX_WINDOW_ITEMS;
    if (tooMany && width > 0) return { mark: { since: mark.since, to: windowEnd(mark.since, width, page.count) }, more: true };
    const known = await run.ctx.mirror.versions(page.items.map((item) => item.id));
    let deferred = false;
    for (const item of page.items) if ((await writeNote(run, item, known.get(item.id))) === "deferred") deferred = true;

    // One second that holds more than a run can read is the only window whose place is kept between runs.
    const again: Mark = { since: mark.since, to, ...(tooMany && after && { after }) };
    if (deferred || (count !== undefined && page.count !== count)) return { mark: again, more: false };
    if (!page.hasNextPage || !page.endCursor) {
      const since = plusSeconds(to, 1);
      return since > run.until ? { mark: { since }, more: false } : { mark: { since, to: windowEnd(since, width + 1, page.count) }, more: true };
    }
    count = page.count;
    after = page.endCursor;
  }
  return { mark: { since: mark.since, to, ...((count ?? 0) > MAX_WINDOW_ITEMS && after && { after }) }, more: false };
}

/**
 * Reads the notes checked longest ago again by id. This corrects what no search shows: an item that no longer involves
 * the account, a deleted comment, a deleted item. An item counts as gone, and its note is deprecated, only when GitHub
 * does not find it while its repository is in sight; anything else can be lost access, which says nothing about it.
 * The notes of a repository the scope no longer covers stay as they are.
 */
async function recheck(run: Run): Promise<void> {
  const refs = await run.ctx.mirror.stalest(RECHECKS_PER_RUN, run.ctx.now);
  if (refs.length === 0) return;
  const ids = refs.map((ref) => ref.externalId);
  const repoOf = (ref: MailRef) => (typeof ref.locator?.repo === "string" ? ref.locator.repo : null);
  const [found, known] = await Promise.all([run.client.lookup({ items: ids, repos: [...new Set(refs.flatMap((ref) => repoOf(ref) ?? []))] }), run.ctx.mirror.versions(ids)]);
  for (const [i, ref] of refs.entries()) {
    const item = found.items[i] ?? "hidden";
    const repo = typeof item === "object" ? item.repo.nameWithOwner : found.repos.get(repoOf(ref) ?? "");
    const covered = repo !== undefined && scopeCovers(run.scope, repo);
    if (covered && typeof item === "object") {
      // Unwritten news keeps its place in line, so the next run comes back to it first.
      if ((await writeNote(run, item, known.get(item.id))) === "deferred") continue;
      await run.ctx.mirror.recordPresence(ref.externalId, { state: "present", at: { locator: { repo: item.repo.id }, url: item.url } }, run.ctx.now);
      continue;
    }
    const gone = covered && item === "missing";
    await run.ctx.mirror.recordPresence(ref.externalId, { state: gone ? "gone" : "unknown" }, run.ctx.now);
    if (gone) run.tally.removed++;
  }
}

export async function syncGithub(ctx: Run["ctx"]): Promise<SyncOutcome> {
  const { scope } = githubConfigSchema.parse(ctx.config);
  // Before any request: with no owner, the search would reach whatever the account can see, other workspaces' included.
  if (scope.repos.length === 0) throw new Error("가져올 조직이나 계정이 없어요. 이 연결의 ‘가져올 항목 설정’에서 골라 주세요.");
  const client = new GithubClient(new GithubTokens({ app: githubApp(env), secret: parseOAuthSecret(ctx.secret), patch: ctx.patchSecret, now: () => Date.now() }));
  // A repository the app gains later has a past the marks already went by, so a changed installation starts over like a changed scope or account.
  const fingerprint = await sha256Hex(JSON.stringify([scope.involvement, [...scope.repos].sort(), ctx.account ?? "", await client.installations()]));
  const saved = cursorSchema.safeParse(ctx.cursor).data;
  const lookback = stamp(ctx.now - LOOKBACK_MS);
  // Starting over never moves a mark forward: a row that was paused for a month still owes that month.
  const startOf = (stream: Stream): Mark => ({ since: saved && saved[stream].since < lookback ? saved[stream].since : lookback });
  let cursor: Cursor = saved?.fingerprint === fingerprint ? saved : { fingerprint, issues: startOf("issues"), discussions: startOf("discussions") };
  const run: Run = {
    ctx,
    client,
    scope,
    until: stamp(ctx.now - QUIET_MS),
    pagesLeft: MAX_PAGES_PER_RUN,
    writesLeft: MAX_ITEMS_PER_RUN,
    tally: { created: 0, updated: 0, removed: 0 },
  };
  // The search that is further behind goes first, so a long import of one never starves the other.
  for (const stream of STREAMS.toSorted((a, b) => cursor[a].since.localeCompare(cursor[b].since))) {
    for (let more = cursor[stream].since <= run.until; more && run.pagesLeft > 0; ) {
      const step = await readWindow(run, stream, cursor[stream]);
      more = step.more;
      cursor = { ...cursor, [stream]: step.mark };
      await ctx.saveCursor(cursor);
    }
  }
  await recheck(run);
  return { cursor, ...run.tally };
}

export const provider: Provider = {
  // Per page a version lookup and a cursor save; the writes; the recheck; a token refresh, and the re-reads of a refused one;
  // the account connection's load, and its mark when the sign-in is gone. 4 * 2 + 10 * 15 + 2 + 10 * 7 + 10 + 5 + 2 = 247.
  maxQueries: MAX_PAGES_PER_RUN * (QUERIES.read + QUERIES.cursorSave) + MAX_ITEMS_PER_RUN * UPSERT + 2 * QUERIES.read + RECHECKS_PER_RUN * QUERIES.presence + QUERIES.secretRotation + REFUSED_REFRESH_READS * QUERIES.read + 2 * QUERIES.read,
  parseConfig(raw) {
    const config = newGithubConfigSchema.safeParse(raw ?? {});
    if (!config.success) throw invalid(config.error.issues[0]!.message);
    return config.data;
  },

  async validate() {
    return { label: "GitHub" };
  },

  sync: syncGithub,
};
