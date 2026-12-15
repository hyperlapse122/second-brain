import { readCapped } from "../lib/read-capped.ts";
import { DriveError, type DriveClient, type DriveFile } from "./google-drive.ts";
import { MAX_ATTACHMENT_BYTES, readAttachments, routeAttachment, TOO_LARGE, type MarkdownConverter } from "./mail/attachments.ts";
import { noMip } from "./mail/mip.ts";

/** What a file is called in the note's tags: `drive:<kind>`. */
export type DriveKind = "doc" | "sheet" | "slides" | "file";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const NOT_CONVERTIBLE = "건너뜀 (지원하지 않는 형식)";
const NOT_DOWNLOADABLE = "건너뜀 (다운로드가 제한됨)";
/** Reasons Drive refuses to hand over one file's bytes, as against refusing the request (a rate limit, a lost sign-in). */
const REFUSALS: Record<string, string> = { exportSizeLimitExceeded: TOO_LARGE, cannotDownloadFile: NOT_DOWNLOADABLE, fileNotDownloadable: NOT_DOWNLOADABLE };

/** How each Google-native type is read. Spreadsheets go out as xlsx because CSV carries only the first sheet. */
const NATIVE: Record<string, { kind: DriveKind; export: string; as: "text" | "convert" }> = {
  "application/vnd.google-apps.document": { kind: "doc", export: "text/markdown", as: "text" },
  "application/vnd.google-apps.spreadsheet": { kind: "sheet", export: XLSX, as: "convert" },
  "application/vnd.google-apps.presentation": { kind: "slides", export: "text/plain", as: "text" },
};

const GOOGLE_APPS = "application/vnd.google-apps.";

/** The kind of note a file becomes, or null for what is no note: folders, shortcuts, forms, and every other Google-native type with no export. */
export function driveKind(mimeType: string): DriveKind | null {
  if (!mimeType.startsWith(GOOGLE_APPS)) return "file";
  return NATIVE[mimeType]?.kind ?? null;
}

/** The text of a file, or why there is none: the note is still made, with the reason in place of the text. */
export type DriveContent = { text: string } | { skipped: string };

/** `Pick<DriveClient, "export" | "media">`: the two reads the content table needs. */
type DriveReader = Pick<DriveClient, "export" | "media">;

async function convert(name: string, mimeType: string, bytes: Uint8Array<ArrayBuffer>, converter: MarkdownConverter | undefined): Promise<DriveContent> {
  const [outcome] = await readAttachments([{ name, mimeType, bytes }], { converter, mip: noMip });
  return outcome?.kind === "text" ? { text: outcome.markdown } : { skipped: outcome?.note ?? NOT_CONVERTIBLE };
}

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
  if (native) {
    const response = await drive.export(file.id, native.export);
    if (!response) return null;
    const bytes = await readCapped(response, MAX_ATTACHMENT_BYTES);
    if (!bytes) return { skipped: TOO_LARGE };
    return native.as === "text" ? { text: new TextDecoder().decode(bytes) } : convert(`${file.name || file.id}.xlsx`, XLSX, bytes, converter);
  }
  if (driveKind(file.mimeType) !== "file") return { skipped: NOT_CONVERTIBLE };
  if (Number(file.size) > MAX_ATTACHMENT_BYTES) return { skipped: TOO_LARGE };
  const route = routeAttachment(file.name, file.mimeType);
  if (route.via === "none") return { skipped: NOT_CONVERTIBLE };
  const response = await drive.media(file.id);
  if (!response) return null;
  const bytes = await readCapped(response, MAX_ATTACHMENT_BYTES);
  if (!bytes) return { skipped: TOO_LARGE };
  return convert(file.name, file.mimeType, bytes, converter);
}
