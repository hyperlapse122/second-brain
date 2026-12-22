import { detectMip } from "./mip-detect.ts";
import { MipError, type MipResolver } from "./mip.ts";

/** What one attachment became. `skipped.note` is the text after the file name in the note. */
export type AttachmentOutcome =
  | { name: string; kind: "text"; markdown: string; mip?: "decrypted" }
  | { name: string; kind: "skipped"; note: string };

/** `unsupported` is a file that fails the same way every time; `failed` is a converter that did not answer. */
export type FileOutcome =
  | Extract<AttachmentOutcome, { kind: "text" }>
  | (Extract<AttachmentOutcome, { kind: "skipped" }> & { reason: "unsupported" | "failed" });

export interface AttachmentInput {
  name: string;
  mimeType: string;
  bytes: Uint8Array<ArrayBuffer>;
  /** Set for an image the HTML body embeds (a logo or a signature); such parts are not attachments to read. */
  inline?: boolean;
}

export interface MarkdownConverter {
  toMarkdown(files: Array<{ name: string; blob: Blob }>): Promise<Array<{ name: string; format: string; data?: string; error?: string }>>;
}

export const MAX_ATTACHMENTS = 8;
export const MAX_ATTACHMENT_BYTES = 10_000_000;

const UNSUPPORTED = "건너뜀 (지원하지 않는 형식)";
export const TOO_LARGE = "건너뜀 (파일이 너무 큼)";
export const PROTECTED_LOCKED = "보호됨 (복호화 불가)";

/** What `env.AI.toMarkdown` converts, by extension. */
const CONVERTIBLE: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  svg: "image/svg+xml",
  gif: "image/gif",
  bmp: "image/bmp",
  html: "text/html",
  htm: "text/html",
  xml: "application/xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroenabled.12",
  xlsb: "application/vnd.ms-excel.sheet.binary.macroenabled.12",
  xls: "application/vnd.ms-excel",
  et: "application/vnd.ms-excel",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odt: "application/vnd.oasis.opendocument.text",
  csv: "text/csv",
  numbers: "application/vnd.apple.numbers",
};

/** Read as they are. */
const PLAIN_TEXT = new Set(["txt", "text", "md", "markdown", "log", "json", "ics", "yaml", "yml", "tsv"]);

const extensionOf = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

export type AttachmentRoute = { via: "text" } | { via: "convert"; mimeType: string } | { via: "none" };

/** Decides how a file's text is read. Pure. */
export function routeAttachment(name: string, mimeType: string): AttachmentRoute {
  const ext = name.includes(".") ? extensionOf(name) : "";
  if (ext in CONVERTIBLE) return { via: "convert", mimeType: CONVERTIBLE[ext]! };
  if (PLAIN_TEXT.has(ext) || mimeType === "text/plain" || mimeType === "text/calendar" || mimeType === "text/markdown") return { via: "text" };
  return { via: "none" };
}

export const isInlineImage = (a: { mimeType: string; disposition: string | null; related?: boolean | undefined }) =>
  a.mimeType.startsWith("image/") && (a.related === true || a.disposition === "inline");

type Slot = { name: string; mip?: "decrypted"; outcome?: AttachmentOutcome; convert?: { mimeType: string; bytes: Uint8Array<ArrayBuffer> } };

async function decryptFile(file: AttachmentInput, resolveMip: MipResolver): Promise<{ name: string; bytes: Uint8Array<ArrayBuffer> } | { skipped: string } | null> {
  try {
    const mip = await resolveMip();
    if (!mip) return { skipped: PROTECTED_LOCKED };
    const result = await mip.decrypt(file.name, file.bytes);
    // A password-protected Office file looks like a MIP one; the container says so and the file is read as it is.
    return result.protected ? { name: result.name, bytes: result.data } : null;
  } catch (error) {
    if (!(error instanceof MipError) || error.code !== "not_protected") {
      console.error("MIP decryption failed", error instanceof MipError ? error.code : error);
      return { skipped: PROTECTED_LOCKED };
    }
    return null;
  }
}

type Converted = { markdown: string } | { note: string; reason: "unsupported" | "failed" };

/** Workers AI timeouts, aborts, and quota or capacity limits. `toMarkdown` reports them per file, like a broken file. */
const TEMPORARY = /\b(3007|3008|3036|3040)\b|try again/i;

/** Runs documents through `toMarkdown` in one batch; a batch that fails fails every file in it, and this never throws. */
async function convertAll(files: ReadonlyArray<{ name: string; mimeType: string; bytes: Uint8Array<ArrayBuffer> }>, converter: MarkdownConverter | undefined): Promise<Converted[]> {
  if (files.length === 0) return [];
  if (!converter) return files.map(() => ({ note: "건너뜀 (변환할 수 없음)", reason: "failed" }));
  try {
    const results = await converter.toMarkdown(files.map((f) => ({ name: f.name, blob: new Blob([f.bytes], { type: f.mimeType }) })));
    return files.map((_, i) => {
      const r = results[i];
      if (r && r.format !== "error" && r.data !== undefined) return { markdown: r.data };
      console.error("attachment conversion refused", r?.error);
      return { note: "건너뜀 (변환 실패)", reason: !r || TEMPORARY.test(r.error ?? "") ? "failed" : "unsupported" };
    });
  } catch (error) {
    console.error("attachment conversion failed", error instanceof Error ? error.message : error);
    return files.map(() => ({ note: "건너뜀 (변환 실패)", reason: "failed" }));
  }
}

/** Text files name no encoding. Korean Windows still writes CP949, which `euc-kr` covers and which is rarely valid UTF-8. */
function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  for (const encoding of ["utf-8", "euc-kr"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {}
  }
  return new TextDecoder().decode(bytes);
}

/**
 * Reads one file whose bytes a source already holds: plain text as it is, a document through `toMarkdown`. It does no
 * MIP decryption and applies no size or count cap, so the caller caps the bytes first. This never throws.
 */
export async function readOneFile(file: Pick<AttachmentInput, "name" | "mimeType" | "bytes">, converter: MarkdownConverter | undefined): Promise<FileOutcome> {
  const { name } = file;
  const route = routeAttachment(name, file.mimeType);
  if (route.via === "none") return { name, kind: "skipped", note: UNSUPPORTED, reason: "unsupported" };
  if (route.via === "text") return { name, kind: "text", markdown: decodeText(file.bytes) };
  const [result = { note: UNSUPPORTED, reason: "failed" as const }] = await convertAll([{ name, mimeType: route.mimeType, bytes: file.bytes }], converter);
  return "markdown" in result ? { name, kind: "text", markdown: result.markdown } : { name, kind: "skipped", ...result };
}

/**
 * Turns attachments into text: protected files are decrypted first, then plain text is read as it is and documents go
 * through `toMarkdown` in one batch. A file that cannot be read becomes a skipped entry; this never throws.
 */
export async function readAttachments(files: readonly AttachmentInput[], deps: { converter?: MarkdownConverter | undefined; mip: MipResolver }): Promise<AttachmentOutcome[]> {
  const slots: Slot[] = [];
  for (const file of files.filter((f) => !f.inline)) {
    if (slots.length >= MAX_ATTACHMENTS) {
      slots.push({ name: file.name, outcome: { name: file.name, kind: "skipped", note: "건너뜀 (첨부가 너무 많음)" } });
      continue;
    }
    if (file.bytes.length > MAX_ATTACHMENT_BYTES) {
      slots.push({ name: file.name, outcome: { name: file.name, kind: "skipped", note: TOO_LARGE } });
      continue;
    }
    let { name, bytes } = file;
    let mip: Slot["mip"];
    const kind = detectMip(file);
    if (kind === "mail") {
      slots.push({ name, outcome: { name, kind: "skipped", note: UNSUPPORTED } });
      continue;
    }
    if (kind === "file") {
      const opened = await decryptFile(file, deps.mip);
      if (opened && "skipped" in opened) {
        slots.push({ name, outcome: { name, kind: "skipped", note: opened.skipped } });
        continue;
      }
      if (opened) {
        ({ name, bytes } = opened);
        mip = "decrypted";
      }
    }
    const route = routeAttachment(name, file.mimeType);
    if (route.via === "none") slots.push({ name, ...(mip ? { mip } : {}), outcome: { name, kind: "skipped", note: UNSUPPORTED } });
    else if (route.via === "text") slots.push({ name, ...(mip ? { mip } : {}), outcome: { name, kind: "text", markdown: new TextDecoder().decode(bytes), ...(mip ? { mip } : {}) } });
    else slots.push({ name, ...(mip ? { mip } : {}), convert: { mimeType: route.mimeType, bytes } });
  }

  const pending = slots.filter((s) => s.convert);
  const converted = await convertAll(pending.map((s) => ({ name: s.name, mimeType: s.convert!.mimeType, bytes: s.convert!.bytes })), deps.converter);
  pending.forEach((s, i) => {
    const result = converted[i]!;
    s.outcome = "markdown" in result ? { name: s.name, kind: "text", markdown: result.markdown, ...(s.mip ? { mip: s.mip } : {}) } : { name: s.name, kind: "skipped", note: result.note };
  });
  return slots.map((s) => s.outcome!);
}
