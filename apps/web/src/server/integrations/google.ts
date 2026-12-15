import { env } from "cloudflare:workers";
import { z } from "zod";
import { driveListingSchema, type DriveListing, type DriveSource } from "../../shared/drive.ts";
import { MAX_CONTENT_CHARS } from "../domain/notes.ts";
import { toBase64Url } from "../lib/crypto.ts";
import { googleClient, GoogleTokens } from "./google-auth.ts";
import { googleConfigSchema, type GoogleConfig } from "./google-config.ts";
import { driveKind, readDriveContent, type DriveContent, type DriveKind } from "./google-content.ts";
import { DriveClient, DriveError, FILE_FIELDS, FOLDER_MIME, type DriveChange, type DriveFile } from "./google-drive.ts";
import { Selector } from "./google-selector.ts";
import type { Mirror, MirrorItem } from "./mirror.ts";
import { NetworkError, parseOAuthSecret, SigninRequiredError } from "./oauth.ts";
import { itemProgress, SKIPPED } from "./progress.ts";
import { QUERIES, UPSERT } from "./query-cost.ts";
import { IDS_PER_QUERY, MAX_ITEMS_PER_RUN, type Provider, type SyncContext, type SyncOutcome } from "./types.ts";

/**
 * Pages of files or changes one run reads before it saves its place and stops; the next run goes on. This and the
 * caps below (`MAX_REMOVALS_PER_RUN`, `MAX_ITEMS_PER_RUN` reads, `MAX_FOLDER_LOOKUPS_PER_RUN`) are what one run may
 * spend. D1 allows 1,000 queries per invocation, and the cron runs several integrations in one, so they bound a
 * Drive row's worst run, which is `provider.maxQueries`. The counts come from reading the code, and the tests run
 * the cap cases against a real schema (`google-sync.test.ts`). `runSync`'s own 3 queries are not in this sum:
 * - the cursor is saved once per page, once at the start of a fresh import, once more when the `changes` phase hands
 *   over to its retries, and twice around each file read (`itemProgress`): 5 + 1 + 1 + 2 * 10 = 27;
 * - each page looks up the mirrored versions once, and an import page also marks its files seen once: 5 * 2 = 10;
 * - a read that writes a note costs `UPSERT` (14: the lookup, the workspace and container, the note, its event or
 *   history, the item row, the due-date marks, and the enrichment that follows): 10 * 14 = 140;
 * - a removal costs `QUERIES.removed` (6), and a sweep also spends 2 on listing its candidates and marking the kept
 *   ones seen: 15 * 6 + 2 = 92;
 * - the retry of failed reads, which runs once at the end of a run in the `changes` phase, looks up the failed ones
 *   in one query and may need a second; the reads and removals it makes come out of the same caps as above: 2;
 * - one token refresh, rotated through `patchIntegrationSecret`: `QUERIES.secretRotation` (10).
 * That is 281 queries in the worst run, which an import that ends in its sweep can reach. Drive calls, folder
 * lookups, and the checks a sweep makes are HTTP and cost no D1 query: at most 1 token refresh, 1 start token, 5
 * listing pages, 5 lookups that place a selected folder in its shared drive, 10 reads, 100 folder lookups, the 15
 * candidate checks, and 10 lookups of failed files before their retry, which is under 150 subrequests.
 */
const MAX_PAGES_PER_RUN = 5;
/** Notes one run removes or checks for removal. A large deselection is spread over runs. */
const MAX_REMOVALS_PER_RUN = 15;
/** Files or changes per page: what one lookup by id can carry under D1's bound-parameter limit. */
const PAGE_SIZE = IDS_PER_QUERY;
/** How long a listing stays good: a full import starts again after this, which catches what the change feed cannot show (a folder moved out of the selection). */
const REIMPORT_AFTER_MS = 7 * 86_400_000;

/**
 * Where a Drive sync is. Each place carries a fingerprint of the account and selectors it was made for, so a cursor
 * saved before the owner changed either is not followed. With no usable cursor the sync takes the change feed's
 * current token, then reads a queue of listings (`import`): one per selector, plus one for every folder a listing
 * meets, each read page by page. Then it removes the notes no listing showed and Drive no longer backs (`sweep`). Then
 * it follows the feed from the token it took before listing (`changes`), so a file that changed during the import is
 * applied once the import ends. A change to a folder the selectors cover adds a listing of that folder to `rescan`,
 * which is read before more changes are, and a shared drive the row selected does the same. `lastFullImportAt` is when
 * the last import finished; a week after that the sync imports again.
 */
const fingerprint = z.string();
const listings = z.array(driveListingSchema);
/** The changes of one page that are done, by file (or drive) and the time of the entry applied. */
const appliedSchema = z.record(z.string(), z.string());
type Applied = z.infer<typeof appliedSchema>;
const cursorSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("import"), fingerprint, queue: listings, pageToken: z.string().optional(), startPageToken: z.string(), startedAt: z.number() }),
  z.object({ phase: z.literal("sweep"), fingerprint, startPageToken: z.string(), startedAt: z.number() }),
  z.object({ phase: z.literal("changes"), fingerprint, pageToken: z.string(), applied: appliedSchema.optional(), rescan: listings, rescanPageToken: z.string().optional(), lastFullImportAt: z.number() }),
]);
export type DriveCursor = z.infer<typeof cursorSchema>;
type CursorIn<Phase extends DriveCursor["phase"]> = Extract<DriveCursor, { phase: Phase }>;

/** The saved cursor, or null for a first run, one that is not a Drive cursor, and one made for other selectors or another account. */
export const readCursor = (raw: Record<string, unknown>, expected: string): DriveCursor | null => {
  const cursor = cursorSchema.safeParse(raw).data;
  return cursor?.fingerprint === expected ? cursor : null;
};

const listingKey = (listing: DriveListing) => (listing.kind === "shared" ? "shared" : `${listing.kind}:${listing.id}`);

/** What a cursor is valid for: the account and the selectors, in any order. */
export async function fingerprintOf(config: Pick<GoogleConfig, "email" | "sources">): Promise<string> {
  const sources = config.sources.map(listingKey).sort();
  return toBase64Url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([config.email ?? "", sources])))).slice(0, 16);
}

/**
 * `found` ahead of `queue`, so a folder's subfolders are read before its siblings and the queue stays short, without
 * any listing the queue already holds. The listing being read, which carries a page token, stays first. A folder that an
 * earlier listing of the same import read is not remembered, which Drive's one parent per folder makes harmless.
 */
const enqueue = (found: readonly DriveListing[], queue: readonly DriveListing[]): DriveListing[] => {
  const seen = new Set(queue.map(listingKey));
  const fresh: DriveListing[] = [];
  for (const listing of found) {
    if (seen.has(listingKey(listing))) continue;
    seen.add(listingKey(listing));
    fresh.push(listing);
  }
  return [...fresh, ...queue];
};

const KIND_LABEL: Record<DriveKind, string> = { doc: "문서", sheet: "스프레드시트", slides: "프레젠테이션", file: "파일" };

/** A note's version: a rename changes it as much as an edit does, so both refresh the note. */
export const versionOf = (file: DriveFile) => `${file.modifiedTime}|${file.name}`;

/** Reads of one file version that may fail before the sync stops trying; the placeholder it then keeps stands until the file changes. */
const MAX_READ_ATTEMPTS = 3;
const FAILED_MARK = "failed:";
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
const failedVersion = (real: string, attempts: number): string => (attempts >= MAX_READ_ATTEMPTS ? real : `${FAILED_MARK}${attempts}:${real}`);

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
  (error instanceof DriveError && (error.status === 429 || error.status >= 500 || (error.status === 403 && /rateLimit|quota|dailyLimit/i.test(error.reason ?? ""))));

const TIMED_OUT = "건너뜀 (시간 초과)";
const UNREADABLE = "건너뜀 (읽기 실패)";
/** The reason for a file whose read stopped the run twice (out of memory or CPU): the progress record skips it instead of crashing a third time. */
const INTERRUPTED = "건너뜀 (처리 중 중단됨)";

/** Why one file could not be read, as the note says it. */
const failureNote = (error: unknown): string => {
  const cause = error instanceof NetworkError ? error.cause : error;
  return cause instanceof DOMException && (cause.name === "TimeoutError" || cause.name === "AbortError") ? TIMED_OUT : UNREADABLE;
};

/** Whether Drive no longer accepts a page token it issued, so the only way back in step is to list everything again. */
const rejectsPageToken = (error: unknown) => error instanceof DriveError && (error.status === 404 || error.status === 410 || (error.status === 400 && error.location === "pageToken"));

/** The part of a mirror a Drive sync uses, so a test can stand in for it with the same signatures. */
export type DriveMirror = Pick<Mirror, "versions" | "versionsStartingWith" | "upsert" | "setVersion" | "remove" | "touch" | "unseenSince">;
export type DriveContext = Omit<SyncContext, "mirror"> & { mirror: DriveMirror };

interface Run {
  ctx: DriveContext;
  fingerprint: string;
  drive: DriveClient;
  selector: Selector;
  tally: { created: number; updated: number; removed: number };
  /** Files left to read in this run, by export or download; reading a file is the costly step. */
  readsLeft: number;
  /** Files whose read failed in this run, which the retry of failed reads leaves for a later run. */
  failedNow: Set<string>;
  /** Notes left to remove or to check for removal in this run. */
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
  // A note that already holds the file's text keeps it; only its version records the failed attempt.
  const keepOrPlace = async (reason: string, version: string) => {
    if (known.has(file.id)) {
      await ctx.mirror.setVersion(file.id, version, ctx.now);
      return "unchanged" as const;
    }
    return ctx.mirror.upsert(noteFor(file, kind, { skipped: reason }, version), ctx.now);
  };
  const result = await run.progress.run(position, file.id, async () => {
    let content: DriveContent | null;
    try {
      content = await readDriveContent(file, run.drive, env.AI);
    } catch (error) {
      if (endsRun(error)) throw error;
      console.error("drive file unreadable", file.id, error instanceof Error ? error.message : error);
      run.failedNow.add(file.id);
      return keepOrPlace(failureNote(error), failedVersion(real, attempts + 1));
    }
    if (!content) return "gone" as const;
    return ctx.mirror.upsert(noteFor(file, kind, content, real), ctx.now);
  });
  // The attempts are at their end: the real version is stored, so the file is read again only when it changes.
  const outcome = result === SKIPPED ? await keepOrPlace(INTERRUPTED, failedVersion(real, MAX_READ_ATTEMPTS)) : result;
  if (outcome === "gone") tally.removed += (await ctx.mirror.remove(file.id)) ? 1 : 0;
  else if (outcome === "created") tally.created++;
  else if (outcome === "updated") tally.updated++;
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

/** What one step of the sync decided: the next place to go on from, or the place to stop and save. */
type Step = { next: DriveCursor } | { stop: Record<string, unknown> };

/** What reading one page of a listing found. `restart` means Drive no longer accepts the page token the listing was at. */
type Scanned = "deferred" | { restart: DriveListing } | { nextPageToken: string | undefined; folders: DriveListing[] };

/**
 * Reads one page of a listing and brings every file on it up to date; an import and a rescan both do this. The
 * folders on the page are handed back for the caller to read next. With `seen`, the page's files are marked seen for
 * the sweep that follows an import.
 */
async function scanListing(run: Run, listing: DriveListing, pageToken: string | undefined, position: Record<string, unknown>, seen: boolean): Promise<Scanned> {
  const notFound = (error: unknown) => !pageToken && error instanceof DriveError && error.status === 404;
  const asOutsider: DriveListing | null = listing.kind === "folder" && listing.driveId ? { ...listing, driveId: null } : null;
  const page = await run.drive.listFiles(listing, pageToken, PAGE_SIZE).catch((error: unknown) => {
    if (pageToken && rejectsPageToken(error)) return "restart" as const;
    // Someone who can open a folder in a shared drive without being a member of the drive cannot list the drive's corpus.
    if (asOutsider && !pageToken && error instanceof DriveError && (error.status === 404 || (error.status === 403 && error.reason === "teamDriveMembershipRequired"))) return "outsider" as const;
    // The folder or shared drive is gone or no longer shared: nothing to list, and the sweep asks Drive about each of its notes.
    if (notFound(error) && listing.kind !== "shared") return { files: [], nextPageToken: undefined };
    throw error;
  });
  if (page === "restart") return { restart: listing };
  if (page === "outsider") return { restart: asOutsider! };
  const files = page.files.filter((file) => !file.trashed && driveKind(file.mimeType));
  const known = await run.ctx.mirror.versions(files.map((f) => f.id));
  for (const file of files) if ((await mirrorFile(run, file, known, position)) === "deferred") return "deferred";
  // Every file the listing showed counts as seen, including one whose read failed.
  if (seen) await run.ctx.mirror.touch(files.map((f) => f.id), run.ctx.now);
  // A folder listed as the owner's own (no drive, or a drive the owner is not a member of) has subfolders listed the same way.
  const inherited = (file: DriveFile) => (listing.kind === "folder" && listing.driveId === null ? null : (file.driveId ?? null));
  const folders = page.files.filter((file) => !file.trashed && file.mimeType === FOLDER_MIME).map((file): DriveListing => ({ kind: "folder", id: file.id, driveId: inherited(file) }));
  return { nextPageToken: page.nextPageToken, folders };
}

/**
 * The listing with the shared drive its folder sits in. A selected folder does not say, so it is asked once, as its
 * listing starts, and the answer goes back into the cursor; every folder a listing meets already carries it.
 */
async function placed(run: Run, listing: DriveListing): Promise<DriveListing> {
  if (listing.kind !== "folder" || listing.driveId !== undefined) return listing;
  const folder = await run.drive.getFile(listing.id, "id,driveId");
  return { ...listing, driveId: folder?.driveId ?? null };
}

async function importStep(run: Run, cursor: CursorIn<"import">): Promise<Step> {
  const [queued, ...rest] = cursor.queue;
  const { fingerprint, startPageToken, startedAt } = cursor;
  if (!queued) return { next: { phase: "sweep", fingerprint, startPageToken, startedAt } };
  const listing = await placed(run, queued);
  const scanned = await scanListing(run, listing, cursor.pageToken, cursor, true);
  const { pageToken: _page, ...atFirstPage } = cursor;
  // Where the folder sits is kept in the queue, so the cursor never asks about it twice.
  if (scanned === "deferred") return { stop: { ...cursor, queue: [listing, ...rest] } };
  // A listing that spans several cron runs can outlive its page token; it starts again from its first page.
  if ("restart" in scanned) return { next: { ...atFirstPage, queue: [scanned.restart, ...rest] } };
  const queue = scanned.nextPageToken ? [listing, ...enqueue(scanned.folders, rest)] : enqueue(scanned.folders, rest);
  return { next: { ...atFirstPage, queue, ...(scanned.nextPageToken ? { pageToken: scanned.nextPageToken } : {}) } };
}

/** A file's metadata, null when Drive says it is gone, undefined when Drive cannot settle it for now. */
async function fetchFile(run: Run, id: string): Promise<DriveFile | null | undefined> {
  return run.drive.getFile(id, FILE_FIELDS).catch((error: unknown) => {
    if (error instanceof DriveError && !endsRun(error)) return undefined;
    throw error;
  });
}

/** How a sweep candidate stands: its file is gone, or still there. A candidate Drive cannot settle yet is kept. */
async function stillSelected(run: Run, id: string): Promise<boolean> {
  const file = await fetchFile(run, id);
  if (file === undefined) return true;
  return file !== null && (await run.selector.matches(file)) !== "no";
}

/**
 * Spends the reads a run has left on files whose last read failed, so a failed read does not wait for the next import.
 * Each is looked up first: a file that is gone, trashed, or no longer selected loses its note (within the removal cap),
 * and any other is read again, which counts as one more attempt. A file whose read failed in this run waits for the next.
 */
async function retryFailedReads(run: Run, position: Record<string, unknown>): Promise<void> {
  if (run.readsLeft === 0) return;
  const failed = await run.ctx.mirror.versionsStartingWith(FAILED_MARK, run.readsLeft + run.failedNow.size);
  const unsettled: string[] = [];
  try {
    await retryEach(run, failed, unsettled, position);
  } finally {
    // One Drive could not settle goes to the back of the line, so it cannot hold the others up.
    if (unsettled.length) await run.ctx.mirror.touch(unsettled, run.ctx.now);
  }
}

async function retryEach(run: Run, failed: Known, unsettled: string[], position: Record<string, unknown>): Promise<void> {
  for (const id of failed.keys()) {
    if (run.failedNow.has(id)) continue;
    if (run.readsLeft === 0) return;
    const file = await fetchFile(run, id);
    const match = file === undefined ? "unknown" : file ? await run.selector.matches(file) : "no";
    if (match === "unknown") unsettled.push(id);
    else if ((match === "no" || !file ? await dropNote(run, id, failed) : await mirrorFile(run, file!, failed, position)) === "deferred") return;
  }
}

/** The retries are extra work: any failure there but a lost sign-in ends them, never the run whose feed work already succeeded. */
async function retryQuietly(run: Run, position: Record<string, unknown>): Promise<void> {
  try {
    await retryFailedReads(run, position);
  } catch (error) {
    // A lost sign-in still reaches the row, so it shows what the owner must do.
    if (error instanceof SigninRequiredError) throw error;
    console.error("drive retry of failed reads stopped", error instanceof Error ? error.message : error);
  }
}

/**
 * Removes the notes no listing of the import showed, once Drive says their file is gone, trashed, or no longer
 * selected; a note whose file still matches (a listing missed it) or that Drive cannot settle yet is marked seen and
 * kept, and the next import looks at it again. Each candidate costs one check, and checks and removals together stop at
 * the run's removal cap.
 */
async function sweepStep(run: Run, cursor: CursorIn<"sweep">): Promise<Step> {
  if (run.removalsLeft === 0) return { stop: cursor };
  const unseen = await run.ctx.mirror.unseenSince(cursor.startedAt, run.removalsLeft + 1);
  const batch = unseen.slice(0, run.removalsLeft);
  const kept: string[] = [];
  for (const id of batch) {
    if (await stillSelected(run, id)) kept.push(id);
    else if (await run.ctx.mirror.remove(id)) run.tally.removed++;
  }
  if (kept.length) await run.ctx.mirror.touch(kept, run.ctx.now);
  run.removalsLeft -= batch.length;
  if (unseen.length > batch.length) return { stop: cursor };
  return { next: { phase: "changes", fingerprint: cursor.fingerprint, pageToken: cursor.startPageToken, rescan: [], lastFullImportAt: run.ctx.now } };
}

/** What one change adds to the listings still to read: nothing for a file, the folder for a covered folder, the drive for a selected one. */
async function rescanFor(run: Run, change: DriveChange): Promise<DriveListing | "unknown" | null> {
  if (change.changeType === "drive") return !change.removed && run.selector.selectsDrive(change.driveId) ? { kind: "drive", id: change.driveId! } : null;
  const { file } = change;
  if (change.removed || file?.mimeType !== FOLDER_MIME) return null;
  const covered = await run.selector.coversFolder(file);
  return covered === "yes" ? { kind: "folder", id: file.id, driveId: file.driveId ?? null } : covered === "unknown" ? "unknown" : null;
}

async function applyFileChange(run: Run, change: DriveChange, known: Known, position: Record<string, unknown>): Promise<"done" | "deferred"> {
  const { file, fileId } = change;
  if (!fileId) return "done";
  const match = change.removed || !file ? "no" : await run.selector.matches(file);
  if (match === "unknown") return "deferred";
  if (match === "no" || !file) return dropNote(run, fileId, known);
  return mirrorFile(run, file, known, position);
}

/** A shared drive's root folder has the drive's id, so the kind of change is part of the key. */
const changeKey = (change: DriveChange) => `${change.changeType}:${change.fileId ?? change.driveId ?? ""}`;

/**
 * Whether this very entry was applied before: Drive keeps one entry per file, so the same key at the same time is the
 * same entry, and a newer entry for that file has a newer time. Nothing here relies on the page being ordered by time.
 */
const wasApplied = (change: DriveChange, applied: Applied | undefined) => applied?.[changeKey(change)] === change.time;

const withApplied = (applied: Applied | undefined, change: DriveChange): Applied => ({ ...applied, [changeKey(change)]: change.time });

/** One page of the change feed, or one page of a listing a change asked for; a rescan is read before the feed goes on. */
async function changesStep(run: Run, cursor: CursorIn<"changes">): Promise<Step> {
  const { fingerprint, lastFullImportAt } = cursor;
  const [queued, ...rest] = cursor.rescan;
  if (queued) {
    const listing = await placed(run, queued);
    const scanned = await scanListing(run, listing, cursor.rescanPageToken, cursor, false);
    const { rescanPageToken: _page, ...atFirstPage } = cursor;
    if (scanned === "deferred") return { stop: { ...cursor, rescan: [listing, ...rest] } };
    if ("restart" in scanned) return { next: { ...atFirstPage, rescan: [scanned.restart, ...rest] } };
    const rescan = scanned.nextPageToken ? [listing, ...enqueue(scanned.folders, rest)] : enqueue(scanned.folders, rest);
    return { next: { ...atFirstPage, rescan, ...(scanned.nextPageToken ? { rescanPageToken: scanned.nextPageToken } : {}) } };
  }
  const page = await run.drive.listChanges(cursor.pageToken, PAGE_SIZE).catch((error: unknown) => {
    if (rejectsPageToken(error)) return null;
    throw error;
  });
  if (!page) return { stop: {} };
  // Drive keeps one entry per file, so fetching this page again can shift entries; the entries applied, not a position, say where to go on.
  const todo = page.changes.filter((change) => !wasApplied(change, cursor.applied));
  const known = await run.ctx.mirror.versions(todo.flatMap((c) => (c.changeType === "file" && c.fileId ? [c.fileId] : [])));
  let rescan = cursor.rescan;
  // Only entries still on this page can be skipped again, so the map never outgrows one page.
  let applied: Applied | undefined = Object.fromEntries(page.changes.filter((c) => wasApplied(c, cursor.applied)).map((c) => [changeKey(c), c.time]));
  for (const change of todo) {
    const wanted = await rescanFor(run, change);
    // A change this run cannot place yet, or one past its budget, waits where it is; what came before it is done.
    const waitsHere = { stop: { ...cursor, applied, rescan } };
    if (wanted === "unknown") return waitsHere;
    if (wanted) rescan = enqueue([wanted], rescan);
    else if (change.changeType === "file" && (await applyFileChange(run, change, known, cursor)) === "deferred") return waitsHere;
    applied = withApplied(applied, change);
  }
  const next = { phase: "changes" as const, fingerprint, lastFullImportAt, rescan, pageToken: page.nextPageToken ?? page.newStartPageToken ?? cursor.pageToken };
  return page.nextPageToken || rescan.length ? { next } : { stop: next };
}

/** A fresh import of everything the selectors cover, from a start token taken now so nothing that changes during it is missed. */
async function startImport(run: Run, sources: readonly DriveSource[]): Promise<CursorIn<"import">> {
  const cursor: CursorIn<"import"> = { phase: "import", fingerprint: run.fingerprint, queue: enqueue(sources, []), startPageToken: await run.drive.startPageToken(), startedAt: run.ctx.now };
  await run.ctx.saveCursor(cursor);
  return cursor;
}

export async function syncDrive(ctx: DriveContext): Promise<SyncOutcome> {
  const config = googleConfigSchema.parse(ctx.config);
  const fingerprint = await fingerprintOf(config);
  const saved = readCursor(ctx.cursor, fingerprint);
  const tokens = new GoogleTokens({ client: googleClient(env), secret: parseOAuthSecret(ctx.secret), patch: ctx.patchSecret, now: () => Date.now() });
  const drive = new DriveClient(tokens);
  const run: Run = {
    ctx,
    fingerprint,
    drive,
    selector: new Selector(config.sources, drive),
    tally: { created: 0, updated: 0, removed: 0 },
    readsLeft: MAX_ITEMS_PER_RUN,
    failedNow: new Set(),
    removalsLeft: MAX_REMOVALS_PER_RUN,
    progress: itemProgress(saved ? ctx.cursor : {}, ctx.saveCursor),
  };
  const finish = async (cursor: Record<string, unknown>): Promise<SyncOutcome> => {
    if (cursor.phase === "changes") {
      // Saved first, so a sign-in lost during the retries does not cost the feed's progress.
      await run.ctx.saveCursor(cursor);
      await retryQuietly(run, cursor);
    }
    return { cursor, ...run.tally };
  };

  let cursor: DriveCursor = saved ?? (await startImport(run, config.sources));
  if (cursor.phase === "changes" && ctx.now - cursor.lastFullImportAt > REIMPORT_AFTER_MS) cursor = await startImport(run, config.sources);
  for (let pages = 0; pages < MAX_PAGES_PER_RUN; pages++) {
    const step = await (cursor.phase === "import" ? importStep(run, cursor) : cursor.phase === "sweep" ? sweepStep(run, cursor) : changesStep(run, cursor));
    if ("stop" in step) return await finish(step.stop);
    cursor = step.next;
    await ctx.saveCursor(cursor);
  }
  return await finish(cursor);
}

export const provider: Provider = {
  // The sum in the comment above `MAX_PAGES_PER_RUN`.
  maxQueries: MAX_PAGES_PER_RUN + 2 + 2 * MAX_ITEMS_PER_RUN + 2 * MAX_PAGES_PER_RUN + MAX_ITEMS_PER_RUN * UPSERT + (MAX_REMOVALS_PER_RUN * QUERIES.removed + 2) + 2 + QUERIES.secretRotation,
  parseConfig: (raw) => googleConfigSchema.parse(raw),

  async validate(_secret, raw) {
    const config = googleConfigSchema.parse(raw);
    return { label: config.email ?? "Google Drive" };
  },

  sync: syncDrive,
};
