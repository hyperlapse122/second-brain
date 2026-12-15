import { env } from "cloudflare:workers";
import { z } from "zod";
import type { DriveSource } from "../../shared/drive.ts";
import { MAX_CONTENT_CHARS } from "../domain/notes.ts";
import { toBase64Url } from "../lib/crypto.ts";
import { googleClient, GoogleTokens } from "./google-auth.ts";
import { googleConfigSchema, type GoogleConfig } from "./google-config.ts";
import { driveKind, readDriveContent, type DriveContent, type DriveKind } from "./google-content.ts";
import { DriveClient, DriveError, FOLDER_MIME, type DriveChange, type DriveFile } from "./google-drive.ts";
import type { Mirror, MirrorItem } from "./mirror.ts";
import { NetworkError, parseOAuthSecret, SigninRequiredError } from "./oauth.ts";
import { itemProgress } from "./progress.ts";
import { IDS_PER_QUERY, MAX_ITEMS_PER_RUN, type Provider, type SyncContext, type SyncOutcome } from "./types.ts";

/**
 * What one run may spend. D1 allows 1,000 queries per invocation, shared by every integration the cron runs in it, so
 * the caps below bound a Drive row's worst run (counts from reading the code, not measured):
 * - saving the cursor: 1 per page, plus 2 around each file read (`itemProgress`), so at most 5 + 2 * 10 = 25;
 * - looking up mirrored versions and marking files seen: 2 per page, so at most 10;
 * - reading and writing a note: about 12 queries a file (the lookup, the note and its history, the item row, and the
 *   enrichment that follows), so at most 10 * 12 = 120;
 * - removing a note: about 6 queries, so at most 15 * 6 = 90;
 * - the sync's own bookkeeping around the run: about 5.
 * That is about 250 queries in the worst run; folder lookups and Drive calls are HTTP only and cost none.
 */
/** Pages of files or changes one run reads before it saves its place and stops; the next run goes on. */
const MAX_PAGES_PER_RUN = 5;
/** Notes one run removes. A large deselection is spread over runs. */
const MAX_REMOVALS_PER_RUN = 15;
/** Folders one run looks up while walking a file's ancestors. A file whose walk would pass this is not yet known and waits for the next run. */
const MAX_FOLDER_LOOKUPS_PER_RUN = 100;
/** Files or changes per page: what one lookup by id can carry under D1's bound-parameter limit. */
const PAGE_SIZE = IDS_PER_QUERY;
/** Folders above a file the selector walks before it gives up; Drive has no cycles, so this only bounds a deep tree. */
const MAX_FOLDER_DEPTH = 30;

/**
 * Where a Drive sync is. Each place carries a fingerprint of the account and selectors it was made for, so a cursor
 * saved before the owner changed either is not followed. With no usable cursor the sync takes the change feed's
 * current token, then lists every selected file (`import`), then removes the notes the listing no longer showed
 * (`sweep`), then follows the feed from the token it took before listing (`changes`), so a file that changed during the
 * import is applied once the import ends. An import that Drive said was incomplete skips the sweep, since a file it left
 * out would look deselected.
 */
const fingerprint = z.string();
const cursorSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("import"), fingerprint, startPageToken: z.string(), pageToken: z.string().optional(), startedAt: z.number(), incompleteSearch: z.literal(true).optional() }),
  z.object({ phase: z.literal("sweep"), fingerprint, startPageToken: z.string(), startedAt: z.number() }),
  z.object({ phase: z.literal("changes"), fingerprint, pageToken: z.string() }),
]);
export type DriveCursor = z.infer<typeof cursorSchema>;
type CursorIn<Phase extends DriveCursor["phase"]> = Extract<DriveCursor, { phase: Phase }>;

/** The saved cursor, or null for a first run, one that is not a Drive cursor, and one made for other selectors or another account. */
export const readCursor = (raw: Record<string, unknown>, expected: string): DriveCursor | null => {
  const cursor = cursorSchema.safeParse(raw).data;
  return cursor?.fingerprint === expected ? cursor : null;
};

/** What a cursor is valid for: the account and the selectors, in any order. */
export async function fingerprintOf(config: Pick<GoogleConfig, "email" | "sources">): Promise<string> {
  const sources = config.sources.map((s) => (s.kind === "shared" ? "shared" : `${s.kind}:${s.id}`)).sort();
  return toBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([config.email ?? "", sources])))).slice(0, 16);
}

/** Whether a file belongs to the row. `unknown` means the run's folder lookups ran out before the walk finished, which must never count as `no`. */
export type Match = "yes" | "no" | "unknown";

class LookupsSpent extends Error {}

/** Whether a file belongs to the row: any one selector is enough. Folder selectors walk `parents`, once per folder per run, within the run's lookup budget. */
export class Selector {
  private readonly folders: ReadonlySet<string>;
  private readonly watchesDrives: boolean;
  private readonly parents = new Map<string, Promise<string[]>>();
  private lookupsLeft: number;

  constructor(
    private readonly sources: readonly DriveSource[],
    private readonly drive: Pick<DriveClient, "getFile">,
    lookups = MAX_FOLDER_LOOKUPS_PER_RUN,
  ) {
    this.lookupsLeft = lookups;
    this.folders = new Set(sources.flatMap((s) => (s.kind === "folder" ? [s.id] : [])));
    this.watchesDrives = sources.some((s) => s.kind === "drive" || s.kind === "shared");
  }

  /**
   * Whether a change reshapes what the selectors cover instead of touching one file. A moved folder changes only its own
   * parents while the files under it get no change, and a shared drive that appears or goes changes the files of all its
   * members; only a full listing sees what either did.
   */
  reshapes(change: DriveChange): boolean {
    if (change.changeType === "drive") return this.watchesDrives;
    return this.folders.size > 0 && !change.removed && change.file?.mimeType === FOLDER_MIME;
  }

  async matches(file: DriveFile): Promise<Match> {
    if (file.trashed) return "no";
    for (const source of this.sources) {
      if (source.kind === "shared" && file.sharedWithMeTime && !file.ownedByMe) return "yes";
      if (source.kind === "drive" && file.driveId === source.id) return "yes";
    }
    if (this.folders.size === 0) return "no";
    try {
      return (await this.under(file.parents, 0)) ? "yes" : "no";
    } catch (error) {
      if (error instanceof LookupsSpent) return "unknown";
      throw error;
    }
  }

  private async under(parents: readonly string[], depth: number): Promise<boolean> {
    if (parents.some((p) => this.folders.has(p))) return true;
    if (depth >= MAX_FOLDER_DEPTH) return false;
    for (const parent of parents) if (await this.under(await this.parentsOf(parent), depth + 1)) return true;
    return false;
  }

  private parentsOf(folderId: string): Promise<string[]> {
    let known = this.parents.get(folderId);
    if (!known) {
      if (this.lookupsLeft === 0) throw new LookupsSpent();
      this.lookupsLeft--;
      known = this.drive.getFile(folderId, "id,parents").then(
        (folder) => folder?.parents ?? [],
        (error: unknown) => {
          if (error instanceof DriveError && error.status === 403) return [];
          throw error;
        },
      );
      this.parents.set(folderId, known);
    }
    return known;
  }
}

/** The listing an import reads: every non-folder file the account can see, narrowed server-side when only Shared with me is wanted. */
export const importQuery = (sources: readonly DriveSource[]): string =>
  ["trashed = false", `mimeType != '${FOLDER_MIME}'`, ...(sources.every((s) => s.kind === "shared") ? ["sharedWithMe = true"] : [])].join(" and ");

const KIND_LABEL: Record<DriveKind, string> = { doc: "문서", sheet: "스프레드시트", slides: "프레젠테이션", file: "파일" };

/** A note's version: a rename changes it as much as an edit does, so both refresh the note. */
export const versionOf = (file: DriveFile) => `${file.modifiedTime}|${file.name}`;

/** Reads of one file version that may fail before the sync stops trying; the placeholder it then keeps stands until the file changes. */
const MAX_READ_ATTEMPTS = 3;
const FAILED_PREFIX = /^failed:(\d+):/;

/** How many reads of this version of a file already failed, from the version its note is stored under. */
const failedAttempts = (stored: string | undefined, real: string): number => {
  const marked = stored ? FAILED_PREFIX.exec(stored) : null;
  return marked && stored!.slice(marked[0].length) === real ? Number(marked[1]) : 0;
};

/**
 * The version a note is stored under after a failed read: the real version marked with the attempt count, so the next
 * pass sees a mismatch and reads again. The last allowed attempt stores the real version, which ends the retries.
 */
const failedVersion = (real: string, attempts: number): string => (attempts >= MAX_READ_ATTEMPTS ? real : `failed:${attempts}:${real}`);

export function noteFor(file: DriveFile, kind: DriveKind, content: DriveContent, version = versionOf(file)): MirrorItem {
  const owner = file.owners.map((o) => o.displayName ?? o.emailAddress).filter(Boolean).join(", ");
  const header = [`- 종류: ${KIND_LABEL[kind]}`, owner ? `- 소유자: ${owner}` : "", file.modifiedTime ? `- 수정: ${file.modifiedTime}` : "", file.webViewLink ? `- 링크: ${file.webViewLink}` : ""].filter(Boolean).join("\n");
  const body = ("text" in content ? content.text : content.skipped).replaceAll("\u0000", "").trim();
  const room = MAX_CONTENT_CHARS - header.length - 100;
  return {
    externalId: file.id,
    version,
    title: file.name.trim() || "(이름 없음)",
    kind: "reference",
    content: `${header}\n\n${body.length > room ? `${body.slice(0, room)}\n\n…(이하 생략)` : body}`.trim(),
    externalUrl: file.webViewLink ?? null,
    tags: ["drive", `drive:${kind}`],
  };
}

/**
 * Whether a failed read says this run cannot go on: the sign-in is lost, a token request failed, or Drive is unwell or
 * unwilling for now. Anything else (a refusal of this one file, a timeout, a dropped connection, a conversion that
 * threw) is the file's failure, and the run goes on with the next file.
 */
const endsRun = (error: unknown) =>
  error instanceof SigninRequiredError ||
  (error instanceof NetworkError && error.during === "token") ||
  (error instanceof DriveError && (error.status === 429 || error.status >= 500 || (error.status === 403 && /rateLimit|quota/i.test(error.reason ?? ""))));

const TIMED_OUT = "건너뜀 (시간 초과)";
const UNREADABLE = "건너뜀 (읽기 실패)";

/** Why one file could not be read, as the note says it. */
const failureNote = (error: unknown): string => {
  const cause = error instanceof NetworkError ? error.cause : error;
  return cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError") ? TIMED_OUT : UNREADABLE;
};

/** Whether Drive no longer accepts a page token it issued, so the only way back in step is to list everything again. */
const rejectsPageToken = (error: unknown) => error instanceof DriveError && (error.status === 404 || error.status === 410 || (error.status === 400 && error.location === "pageToken"));

/** The part of a mirror a Drive sync uses, so a test can stand in for it with the same signatures. */
export type DriveMirror = Pick<Mirror, "versions" | "upsert" | "remove" | "touch" | "unseenSince">;
export type DriveContext = Omit<SyncContext, "mirror"> & { mirror: DriveMirror };

interface Run {
  ctx: DriveContext;
  drive: DriveClient;
  selector: Selector;
  tally: { created: number; updated: number; removed: number };
  /** Files left to read in this run, by export or download; reading a file is the costly step. */
  readsLeft: number;
  /** Notes left to remove in this run. */
  removalsLeft: number;
  progress: ReturnType<typeof itemProgress>;
}

/** The versions mirrored for the files of one page, read once. */
type Known = ReadonlyMap<string, string>;

/**
 * Brings one selected file's note up to date. `deferred` means this run's read budget is spent, so the caller stops
 * and keeps its place: the files before this one then cost only a version check next time. A file whose read fails
 * still gets a note, saying why, and the next pass tries again, up to `MAX_READ_ATTEMPTS` times for one version.
 */
async function mirrorFile(run: Run, file: DriveFile, known: Known, position: Record<string, unknown>): Promise<"done" | "deferred"> {
  const { ctx, tally } = run;
  const kind = driveKind(file.mimeType);
  const real = versionOf(file);
  if (!kind || known.get(file.id) === real) return "done";
  if (run.readsLeft === 0) return "deferred";
  run.readsLeft--;
  const attempts = failedAttempts(known.get(file.id), real);
  const result = await run.progress.run(position, file.id, async () => {
    let content: DriveContent | null;
    let version = real;
    try {
      content = await readDriveContent(file, run.drive, env.AI);
    } catch (error) {
      if (endsRun(error)) throw error;
      console.error("drive file unreadable", file.id, error instanceof Error ? error.message : error);
      content = { skipped: failureNote(error) };
      version = failedVersion(real, attempts + 1);
    }
    if (!content) return "gone" as const;
    return ctx.mirror.upsert(noteFor(file, kind, content, version), ctx.now);
  });
  if (result === "gone") tally.removed += (await ctx.mirror.remove(file.id)) ? 1 : 0;
  else if (result === "created") tally.created++;
  else if (result === "updated") tally.updated++;
  return "done";
}

/** Removes the note of a file that is gone or no longer selected, if it has one and this run has removals left. */
async function dropNote(run: Run, id: string, known: Known): Promise<"done" | "deferred"> {
  if (!known.has(id)) return "done";
  if (run.removalsLeft === 0) return "deferred";
  run.removalsLeft--;
  if (await run.ctx.mirror.remove(id)) run.tally.removed++;
  return "done";
}

async function applyChange(run: Run, id: string, change: DriveChange, known: Known, position: Record<string, unknown>): Promise<"done" | "deferred"> {
  const { file } = change;
  const match = change.removed || !file ? "no" : await run.selector.matches(file);
  if (match === "unknown") return "deferred";
  if (match === "no" || !file) return dropNote(run, id, known);
  return mirrorFile(run, file, known, position);
}

/** What one step of the sync decided: the next place to go on from, or the place to stop and save. */
type Step = { next: DriveCursor } | { stop: Record<string, unknown> };

async function importStep(run: Run, config: GoogleConfig, cursor: CursorIn<"import">): Promise<Step> {
  const { mirror, now } = run.ctx;
  const page = await run.drive.listFiles(importQuery(config.sources), cursor.pageToken, PAGE_SIZE).catch((error: unknown) => {
    if (cursor.pageToken && rejectsPageToken(error)) return null;
    throw error;
  });
  // Drive rejected the saved page token; a listing that spans several cron runs can outlive one.
  if (!page) return { stop: {} };
  const files: DriveFile[] = [];
  for (const file of page.files) {
    if (!driveKind(file.mimeType)) continue;
    const match = await run.selector.matches(file);
    if (match === "unknown") return { stop: cursor };
    if (match === "yes") files.push(file);
  }
  const known = await mirror.versions(files.map((f) => f.id));
  for (const file of files) if ((await mirrorFile(run, file, known, cursor)) === "deferred") return { stop: cursor };
  // Every selected file the listing showed counts as seen, including one whose read failed.
  await mirror.touch(files.map((f) => f.id), now);
  const incomplete = cursor.incompleteSearch || page.incompleteSearch;
  if (page.nextPageToken) return { next: { ...cursor, pageToken: page.nextPageToken, ...(incomplete ? { incompleteSearch: true } : {}) } };
  const { fingerprint, startPageToken, startedAt } = cursor;
  return { next: incomplete ? { phase: "changes", fingerprint, pageToken: startPageToken } : { phase: "sweep", fingerprint, startPageToken, startedAt } };
}

async function sweepStep(run: Run, cursor: CursorIn<"sweep">): Promise<Step> {
  if (run.removalsLeft === 0) return { stop: cursor };
  const unseen = await run.ctx.mirror.unseenSince(cursor.startedAt, run.removalsLeft + 1);
  const batch = unseen.slice(0, run.removalsLeft);
  for (const id of batch) if (await run.ctx.mirror.remove(id)) run.tally.removed++;
  run.removalsLeft -= batch.length;
  if (unseen.length > batch.length) return { stop: cursor };
  return { next: { phase: "changes", fingerprint: cursor.fingerprint, pageToken: cursor.startPageToken } };
}

async function changesStep(run: Run, cursor: CursorIn<"changes">): Promise<Step> {
  const page = await run.drive.listChanges(cursor.pageToken, PAGE_SIZE).catch((error: unknown) => {
    if (rejectsPageToken(error)) return null;
    throw error;
  });
  if (!page || page.changes.some((change) => run.selector.reshapes(change))) return { stop: {} };
  const fileChanges = page.changes.flatMap((change) => (change.changeType === "file" && change.fileId ? [{ id: change.fileId, change }] : []));
  const known = await run.ctx.mirror.versions(fileChanges.map((c) => c.id));
  for (const { id, change } of fileChanges) if ((await applyChange(run, id, change, known, cursor)) === "deferred") return { stop: cursor };
  if (!page.nextPageToken) return { stop: { phase: "changes", fingerprint: cursor.fingerprint, pageToken: page.newStartPageToken ?? cursor.pageToken } };
  return { next: { phase: "changes", fingerprint: cursor.fingerprint, pageToken: page.nextPageToken } };
}

export async function syncDrive(ctx: DriveContext): Promise<SyncOutcome> {
  const config = googleConfigSchema.parse(ctx.config);
  const fingerprint = await fingerprintOf(config);
  const saved = readCursor(ctx.cursor, fingerprint);
  const tokens = new GoogleTokens({ client: googleClient(env), secret: parseOAuthSecret(ctx.secret), patch: ctx.patchSecret, now: () => Date.now() });
  const drive = new DriveClient(tokens);
  const run: Run = {
    ctx,
    drive,
    selector: new Selector(config.sources, drive),
    tally: { created: 0, updated: 0, removed: 0 },
    readsLeft: MAX_ITEMS_PER_RUN,
    removalsLeft: MAX_REMOVALS_PER_RUN,
    progress: itemProgress(saved ? ctx.cursor : {}, ctx.saveCursor),
  };
  const finish = (cursor: Record<string, unknown>): SyncOutcome => ({ cursor, ...run.tally });

  let cursor: DriveCursor;
  if (saved) cursor = saved;
  else {
    cursor = { phase: "import", fingerprint, startPageToken: await drive.startPageToken(), startedAt: ctx.now };
    await ctx.saveCursor(cursor);
  }
  for (let pages = 0; pages < MAX_PAGES_PER_RUN; pages++) {
    const step = await (cursor.phase === "import" ? importStep(run, config, cursor) : cursor.phase === "sweep" ? sweepStep(run, cursor) : changesStep(run, cursor));
    if ("stop" in step) return finish(step.stop);
    cursor = step.next;
    await ctx.saveCursor(cursor);
  }
  return finish(cursor);
}

export const provider: Provider = {
  parseConfig: (raw) => googleConfigSchema.parse(raw),

  async validate(_secret, raw) {
    const config = googleConfigSchema.parse(raw);
    return { label: config.email ?? "Google Drive" };
  },

  sync: syncDrive,
};
