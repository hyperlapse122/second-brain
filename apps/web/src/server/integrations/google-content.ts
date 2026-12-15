import { readCapped } from "../lib/read-capped.ts";
import { DriveError, type DriveClient, type DriveFile } from "./google-drive.ts";
import { MAX_ATTACHMENT_BYTES, readOneFile, routeAttachment, TOO_LARGE, type MarkdownConverter } from "./mail/attachments.ts";

/** What a file is called in the note's tags: `drive:<kind>`. */
export type DriveKind = "doc" | "sheet" | "slides" | "file";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const NOT_CONVERTIBLE = "건너뜀 (지원하지 않는 형식)";
const NOT_DOWNLOADABLE = "건너뜀 (다운로드가 제한됨)";
/** Reasons Drive refuses to hand over one file's bytes, as against refusing the request (a rate limit, a lost sign-in). */
const REFUSALS: Record<string, string> = { exportSizeLimitExceeded: TOO_LARGE, cannotDownloadFile: NOT_DOWNLOADABLE, fileNotDownloadable: NOT_DOWNLOADABLE };

/** How each Google-native type is read: the format Drive exports it as, and the file extension that tells the converter what that is. Spreadsheets go out as xlsx because CSV carries only the first sheet. */
const NATIVE: Record<string, { kind: DriveKind; export: string; extension: string }> = {
  "application/vnd.google-apps.document": { kind: "doc", export: "text/markdown", extension: "md" },
  "application/vnd.google-apps.spreadsheet": { kind: "sheet", export: XLSX, extension: "xlsx" },
  "application/vnd.google-apps.presentation": { kind: "slides", export: "text/plain", extension: "txt" },
};

const GOOGLE_APPS = "application/vnd.google-apps.";

/** The kind of note a file becomes, or null for what is no note: folders, shortcuts, forms, and every other Google-native type with no export. */
export function driveKind(mimeType: string): DriveKind | null {
  if (!mimeType.startsWith(GOOGLE_APPS)) return "file";
  return NATIVE[mimeType]?.kind ?? null;
}

/** The text of a file, or why there is none: the note is still made, with the reason in place of the text. */
export type DriveContent = { text: string } | { skipped: string };

type DriveReader = Pick<DriveClient, "export" | "media">;

/**
 * Reads one file into text. Null when Drive no longer has it (a 404 between the listing and the read), which the caller
 * treats as gone. Reads over the attachment size cap, and Google exports over Drive's own 10 MB limit, come back as a
 * skipped reason; the sync never throws on one file's size.
 */
export async function readDriveContent(file: DriveFile, drive: DriveReader, converter: MarkdownConverter | undefined): Promise<DriveContent | null> {
  try {
    return await read(file, drive, converter);
  } catch (error) {
    const refusal = error instanceof DriveError && error.status === 403 ? REFUSALS[error.reason ?? ""] : undefined;
    if (refusal) return { skipped: refusal };
    throw error;
  }
}

async function read(file: DriveFile, drive: DriveReader, converter: MarkdownConverter | undefined): Promise<DriveContent | null> {
  const native = NATIVE[file.mimeType];
  if (!native) {
    if (driveKind(file.mimeType) !== "file" || routeAttachment(file.name, file.mimeType).via === "none") return { skipped: NOT_CONVERTIBLE };
    if (Number(file.size) > MAX_ATTACHMENT_BYTES) return { skipped: TOO_LARGE };
  }
  const response = native ? await drive.export(file.id, native.export) : await drive.media(file.id);
  if (!response) return null;
  const bytes = await readCapped(response, MAX_ATTACHMENT_BYTES);
  if (!bytes) return { skipped: TOO_LARGE };
  const outcome = await readOneFile(native ? { name: `${file.name || file.id}.${native.extension}`, mimeType: native.export, bytes } : { name: file.name, mimeType: file.mimeType, bytes }, converter);
  return outcome.kind === "text" ? { text: outcome.markdown } : { skipped: outcome.note };
}
