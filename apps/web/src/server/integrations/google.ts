import { env } from "cloudflare:workers";
import { z } from "zod";
import type { DriveSource } from "../../shared/drive.ts";
import { MAX_CONTENT_CHARS } from "../domain/notes.ts";
import { googleClient, GoogleTokens } from "./google-auth.ts";
import { googleConfigSchema } from "./google-config.ts";
import { parseOAuthSecret, SigninRequiredError } from "./oauth.ts";
import { driveKind, readDriveContent, type DriveContent, type DriveKind } from "./google-content.ts";
import { DriveClient, DriveError, FOLDER_MIME, type ChangePage, type DriveChange, type DriveFile } from "./google-drive.ts";
import type { MirrorItem } from "./mirror.ts";
import { itemProgress, SKIPPED } from "./progress.ts";
import { MAX_ITEMS_PER_RUN, type Provider, type SyncContext, type SyncOutcome } from "./types.ts";

/** Pages of files or changes one run reads before it saves its place and stops; the next run goes on. */
const MAX_PAGES_PER_RUN = 5;
/** Folders above a file the selector walks before it gives up; Drive has no cycles, so this only bounds a deep tree. */
const MAX_FOLDER_DEPTH = 30;

/**
 * Where a Drive sync is. With no cursor it takes the change feed's current token, then lists every selected file
 * (`import`) and sweeps what the listing no longer shows, then follows the feed from the token it took before listing
 * (`changes`), so a file that changed during the import is applied once the import ends.
 */
const cursorSchema = z.discriminatedUnion("phase", [
  z.object({ phase: z.literal("import"), startPageToken: z.string(), pageToken: z.string().optional(), startedAt: z.number() }),
  z.object({ phase: z.literal("changes"), pageToken: z.string() }),
]);
export type DriveCursor = z.infer<typeof cursorSchema>;

/** The saved cursor, or null for a first run and for one that is not a Drive cursor. */
export const readCursor = (raw: Record<string, unknown>): DriveCursor | null => cursorSchema.safeParse(raw).data ?? null;

/** Whether a file belongs to the row: any one selector is enough. Folder selectors walk `parents`, once per folder per run. */
export class Selector {
  private readonly folders: ReadonlySet<string>;
  private readonly parents = new Map<string, Promise<string[]>>();

  constructor(
    private readonly sources: readonly DriveSource[],
    private readonly drive: Pick<DriveClient, "getFile">,
  ) {
    this.folders = new Set(sources.flatMap((s) => (s.kind === "folder" ? [s.id] : [])));
  }

  async matches(file: DriveFile): Promise<boolean> {
    if (file.trashed) return false;
    for (const source of this.sources) {
      if (source.kind === "shared" && file.sharedWithMeTime && !file.ownedByMe) return true;
      if (source.kind === "drive" && file.driveId === source.id) return true;
    }
    return this.folders.size > 0 && this.under(file.parents, 0);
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
      // A folder the account cannot read has no known ancestors, so nothing under it can be shown to match.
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

export function noteFor(file: DriveFile, kind: DriveKind, content: DriveContent): MirrorItem {
  const owner = file.owners.map((o) => o.displayName ?? o.emailAddress).filter(Boolean).join(", ");
  const header = [`- 종류: ${KIND_LABEL[kind]}`, owner ? `- 소유자: ${owner}` : "", file.modifiedTime ? `- 수정: ${file.modifiedTime}` : "", file.webViewLink ? `- 링크: ${file.webViewLink}` : ""].filter(Boolean).join("\n");
  const body = ("text" in content ? content.text : content.skipped).replaceAll("\u0000", "").trim();
  const room = MAX_CONTENT_CHARS - header.length - 100;
  return {
    externalId: file.id,
    version: versionOf(file),
    title: file.name.trim() || "(이름 없음)",
    kind: "reference",
    content: `${header}\n\n${body.length > room ? `${body.slice(0, room)}\n\n…(이하 생략)` : body}`.trim(),
    externalUrl: file.webViewLink ?? null,
    tags: ["drive", `drive:${kind}`],
  };
}

/** Whether an error says Drive is unwell or unwilling for now, as against one file being unreadable. */
const isTransient = (error: unknown) =>
  error instanceof SigninRequiredError || (error instanceof DriveError && (error.status === 429 || error.status >= 500 || (error.status === 403 && /rateLimit|quota/i.test(error.reason ?? ""))));

interface Run {
  ctx: SyncContext;
  drive: DriveClient;
  selector: Selector;
  tally: { created: number; updated: number; removed: number };
  /** Exports left in this run; reading a file is the costly step. */
  exports: number;
  progress: ReturnType<typeof itemProgress>;
}

/**
 * Brings one selected file's note up to date. `deferred` means this run's export budget is spent, so the caller stops
 * and keeps its place: the files before this one then cost only a version check next time.
 */
async function mirrorFile(run: Run, file: DriveFile, position: Record<string, unknown>): Promise<"done" | "deferred"> {
  const { ctx, tally } = run;
  const kind = driveKind(file.mimeType);
  if (!kind) return "done";
  if ((await ctx.mirror.version(file.id)) === versionOf(file)) {
    await ctx.mirror.touch(file.id, ctx.now);
    return "done";
  }
  if (run.exports === 0) return "deferred";
  run.exports--;
  try {
    const result = await run.progress.run(position, file.id, async () => {
      const content = await readDriveContent(file, run.drive, env.AI);
      if (!content) return "gone" as const;
      return ctx.mirror.upsert(noteFor(file, kind, content), ctx.now);
    });
    if (result === "gone") {
      tally.removed += (await ctx.mirror.remove(file.id)) ? 1 : 0;
      return "done";
    }
    if (result === "created") tally.created++;
    if (result === "updated") tally.updated++;
  } catch (error) {
    if (isTransient(error)) throw error;
    console.error("drive file skipped", file.id, error instanceof Error ? error.message : error);
  }
  // The listing still shows this file, so the post-import sweep keeps its note even when this read failed.
  await ctx.mirror.touch(file.id, ctx.now);
  return "done";
}

async function applyChange(run: Run, change: DriveChange, position: Record<string, unknown>): Promise<"done" | "deferred"> {
  if (!change.fileId) return "done";
  const { file } = change;
  if (change.removed || !file || file.trashed || !(await run.selector.matches(file))) {
    if (await run.ctx.mirror.remove(change.fileId)) run.tally.removed++;
    return "done";
  }
  return mirrorFile(run, file, position);
}

const RESTART_STATUSES = new Set([400, 404, 410]);

async function syncDrive(ctx: SyncContext): Promise<SyncOutcome> {
  const config = googleConfigSchema.parse(ctx.config);
  const tokens = new GoogleTokens({ client: googleClient(env), secret: parseOAuthSecret(ctx.secret), patch: ctx.patchSecret, now: () => Date.now() });
  const drive = new DriveClient(tokens);
  const run: Run = {
    ctx,
    drive,
    selector: new Selector(config.sources, drive),
    tally: { created: 0, updated: 0, removed: 0 },
    exports: MAX_ITEMS_PER_RUN,
    progress: itemProgress(ctx.cursor, ctx.saveCursor),
  };
  const finish = (cursor: Record<string, unknown>): SyncOutcome => ({ cursor, ...run.tally });

  let cursor = readCursor(ctx.cursor);
  if (!cursor) {
    cursor = { phase: "import", startPageToken: await drive.startPageToken(), startedAt: ctx.now };
    await ctx.saveCursor(cursor);
  }
  for (let pages = 0; pages < MAX_PAGES_PER_RUN; pages++) {
    if (cursor.phase === "import") {
      const page = await drive.listFiles(importQuery(config.sources), cursor.pageToken);
      for (const file of page.files) {
        if ((await run.selector.matches(file)) && (await mirrorFile(run, file, cursor)) === "deferred") return finish(cursor);
      }
      if (page.nextPageToken) cursor = { ...cursor, pageToken: page.nextPageToken };
      else {
        run.tally.removed += await ctx.mirror.sweepUnseen(cursor.startedAt);
        cursor = { phase: "changes", pageToken: cursor.startPageToken };
      }
    } else {
      const page: ChangePage | null = await drive.listChanges(cursor.pageToken).catch((error: unknown) => {
        if (error instanceof DriveError && RESTART_STATUSES.has(error.status)) return null;
        throw error;
      });
      // Drive no longer knows this token (it expired), so the only way back in step is to list everything again.
      if (!page) return finish({});
      for (const change of page.changes) if ((await applyChange(run, change, cursor)) === "deferred") return finish(cursor);
      if (!page.nextPageToken) return finish({ phase: "changes", pageToken: page.newStartPageToken ?? cursor.pageToken });
      cursor = { phase: "changes", pageToken: page.nextPageToken };
    }
    await ctx.saveCursor(cursor);
  }
  return finish(cursor);
}

export const provider: Provider = {
  parseConfig: (raw) => googleConfigSchema.parse(raw),

  // There is nothing to check against Google before the owner signs in; the sign-in itself proves the account.
  async validate(_secret, raw) {
    const config = googleConfigSchema.parse(raw);
    return { label: config.email ?? "Google Drive" };
  },

  sync: syncDrive,
};
