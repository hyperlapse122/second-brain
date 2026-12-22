import { readOneFile, type AttachmentInput, type MarkdownConverter } from "../integrations/mail/attachments.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { unavailable, unsupported } from "./errors.ts";
import { captureNoteOnce, findCapture, MAX_CONTENT_CHARS, type CaptureInput, type CaptureKey } from "./notes.ts";

const CUT_NOTICE = "\n\n[너무 길어서 뒷부분은 저장하지 않았어요]";

/** `content` is the user's own words about the file. */
type FileCaptureInput = Pick<CaptureInput, "title" | "workspace" | "source"> & { content?: string | undefined };

function fileContent(parts: readonly string[]): string {
  const content = parts.map((part) => part.replaceAll("\u0000", "").trim()).filter(Boolean).join("\n\n");
  if (content.length <= MAX_CONTENT_CHARS) return content;
  // A cut can land inside a surrogate pair; the half left behind is dropped.
  return `${content.slice(0, MAX_CONTENT_CHARS - CUT_NOTICE.length).replace(/[\uD800-\uDBFF]$/, "")}${CUT_NOTICE}`;
}

/** Saves the text read out of a file as a note. The file itself is not kept. */
export async function captureFile(
  access: Access,
  file: Pick<AttachmentInput, "name" | "mimeType" | "bytes">,
  { content = "", ...input }: FileCaptureInput,
  once: CaptureKey | undefined,
  converter: MarkdownConverter,
): Promise<{ id: string; created: boolean }> {
  assertCanWrite(access);
  // Asked before converting: a repeat costs no model call, and cannot fail on a conversion it does not need.
  const earlier = once ? await findCapture(access, once.key) : null;
  if (earlier) return { id: earlier, created: false };
  const outcome = await readOneFile(file, converter);
  if (outcome.kind === "skipped") {
    throw outcome.reason === "unsupported" ? unsupported("This type of file cannot be read") : unavailable("The file could not be converted; try again");
  }
  return captureNoteOnce(access, { ...input, content: fileContent([content, file.name, outcome.markdown]) }, once);
}
