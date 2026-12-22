import { env } from "cloudflare:workers";
import { z } from "zod";
import type { GithubScope } from "../../shared/github.ts";
import { sha256Hex } from "../lib/crypto.ts";
import { GithubClient, STREAMS, type Stream } from "./github-api.ts";
import { githubApp, GithubTokens } from "./github-auth.ts";
import { githubConfigSchema } from "./github-config.ts";
import { noteFor } from "./github-note.ts";
import type { Mirror } from "./mirror.ts";
import { parseOAuthSecret } from "./oauth.ts";
import { QUERIES, UPSERT } from "./query-cost.ts";
import { MAX_ITEMS_PER_RUN, type MailPresence, type Provider, type SyncContext, type SyncOutcome } from "./types.ts";

const MINUTE = 60_000;
/** How far back a new row, or one whose scope changed, starts reading. */
const LOOKBACK_MS = 14 * 24 * 60 * MINUTE;
/**
 * An item is read once nothing has happened to it for this long. A busy pull request then becomes one write instead of
 * one per comment, and the search index, which trails GitHub's data, has caught up with what the search asks for.
 */
const QUIET_MS = 30 * MINUTE;
const MAX_PAGES_PER_RUN = 4;
/** Mirrored items a run checks for deletion. */
const PROBES_PER_RUN = 10;

/** Where one search goes on: items updated at `since` or later. `after` is set only inside a run of items that share that very second. */
const markSchema = z.object({ since: z.string(), after: z.string().optional() });
type Mark = z.infer<typeof markSchema>;
/** One mark per search. The fingerprint names the scope they were made for; another scope starts over. */
const cursorSchema = z.object({ fingerprint: z.string(), issues: markSchema, discussions: markSchema });
type Cursor = z.infer<typeof cursorSchema>;

/** GitHub's own timestamp format, so marks and `updatedAt` compare as strings. */
const stamp = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/**
 * The search for one stream between two times, oldest update first. The discussion search reads `OR` as a word and
 * joins repeated `repo:` and `user:` by itself; the advanced issue search needs the `OR` and parentheses.
 */
export function searchQuery(stream: Stream, scope: GithubScope, since: string, until: string): string {
  const repos = scope.repos.map((ref) => (ref.includes("/") ? `repo:${ref}` : `user:${ref}`));
  const where = stream === "issues" ? repos.length > 0 && `(${repos.join(" OR ")})` : repos.join(" ");
  const who = scope.involvement === "mine" && (stream === "issues" ? "(involves:@me OR review-requested:@me)" : "involves:@me");
  return [where, who, `updated:${since}..${until}`, "sort:updated-asc"].filter(Boolean).join(" ");
}

/** The part of a mirror a GitHub sync uses. */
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

/** The mark that goes on from an item: the item's own second is read again, because others may share it. */
const reached = (mark: Mark, updatedAt: string): Mark => (updatedAt > mark.since ? { since: updatedAt } : mark);

/** Reads one page of a search and writes the notes that changed. `more` is whether this search has work left that this run may still do. */
async function readPage(run: Run, stream: Stream, mark: Mark): Promise<{ mark: Mark; more: boolean }> {
  const page = await run.client.search(stream, searchQuery(stream, run.scope, mark.since, run.until), mark.after);
  run.pagesLeft--;
  // The index can still list an item by an older update than GitHub now reports. That item is not quiet, and going on from its time would skip the ones between.
  const items = page.items.filter((item) => item.updatedAt <= run.until);
  const known = await run.ctx.mirror.versions(items.map((item) => item.id));
  let next = mark;
  for (const item of items) {
    const note = noteFor(item);
    const version = note && (await sha256Hex(`${note.title}\n${note.content}`));
    if (note && version && known.get(item.id) !== version) {
      if (run.writesLeft === 0) return { mark: next, more: false };
      run.writesLeft--;
      const result = await run.ctx.mirror.upsert({ ...note, version }, run.ctx.now);
      if (result === "created" || result === "updated") run.tally[result]++;
    }
    next = reached(next, item.updatedAt);
  }
  if (!page.hasNextPage) return { mark: { since: run.until }, more: false };
  // A whole page inside one second cannot be passed by time, so the search's own position passes it.
  return { mark: next.since > mark.since ? next : { since: mark.since, ...(page.endCursor ? { after: page.endCursor } : {}) }, more: true };
}

/**
 * Deprecates the notes of items GitHub no longer has. An item out of sight counts as gone only while its repository is
 * still in sight; otherwise the app was uninstalled or the owner lost access, which says nothing about the item.
 */
async function checkPresence(run: Run): Promise<void> {
  const refs = (await run.ctx.mirror.stalest(PROBES_PER_RUN, run.ctx.now)).map((ref) => ({ ...ref, repo: typeof ref.locator?.repo === "string" ? ref.locator.repo : null }));
  if (refs.length === 0) return;
  const visible = await run.client.visible({ items: refs.map((ref) => ref.externalId), repos: [...new Set(refs.flatMap((ref) => ref.repo ?? []))] });
  for (const { externalId, locator, repo } of refs) {
    const presence: MailPresence = visible.has(externalId) ? { state: "present", at: { locator: locator ?? {}, url: null } } : { state: repo && visible.has(repo) ? "gone" : "unknown" };
    await run.ctx.mirror.recordPresence(externalId, presence, run.ctx.now);
    if (presence.state === "gone") run.tally.removed++;
  }
}

export async function syncGithub(ctx: Run["ctx"]): Promise<SyncOutcome> {
  const { scope } = githubConfigSchema.parse(ctx.config);
  const fingerprint = await sha256Hex(JSON.stringify([scope.involvement, [...scope.repos].sort()]));
  const saved = cursorSchema.safeParse(ctx.cursor).data;
  const start: Mark = { since: stamp(ctx.now - LOOKBACK_MS) };
  let cursor: Cursor = saved?.fingerprint === fingerprint ? saved : { fingerprint, issues: start, discussions: start };
  const run: Run = {
    ctx,
    client: new GithubClient(new GithubTokens({ app: githubApp(env), secret: parseOAuthSecret(ctx.secret), patch: ctx.patchSecret, now: () => Date.now() })),
    scope,
    until: stamp(ctx.now - QUIET_MS),
    pagesLeft: MAX_PAGES_PER_RUN,
    writesLeft: MAX_ITEMS_PER_RUN,
    tally: { created: 0, updated: 0, removed: 0 },
  };
  // The search that is further behind goes first, so a long import of one never starves the other.
  for (const stream of STREAMS.toSorted((a, b) => cursor[a].since.localeCompare(cursor[b].since))) {
    for (let more = true; more && run.pagesLeft > 0; ) {
      const step = await readPage(run, stream, cursor[stream]);
      more = step.more;
      cursor = { ...cursor, [stream]: step.mark };
      await ctx.saveCursor(cursor);
    }
  }
  await checkPresence(run);
  return { cursor, ...run.tally };
}

export const provider: Provider = {
  // Per page a version lookup and a cursor save; the writes; the deletion check; a token refresh, and the re-read of a refresh another run won.
  // 4 * 2 + 10 * 15 + 1 + 10 * 7 + 10 + 1 = 240.
  maxQueries: MAX_PAGES_PER_RUN * (QUERIES.read + QUERIES.cursorSave) + MAX_ITEMS_PER_RUN * UPSERT + QUERIES.read + PROBES_PER_RUN * QUERIES.presence + QUERIES.secretRotation + QUERIES.read,
  parseConfig: (raw) => githubConfigSchema.parse(raw ?? {}),

  async validate(_secret, raw) {
    return { label: githubConfigSchema.parse(raw).login ?? "GitHub" };
  },

  sync: syncGithub,
};
