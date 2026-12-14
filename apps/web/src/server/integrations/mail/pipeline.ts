import type { Attachment, Email } from "postal-mime";
import { htmlToText } from "../mail-filter.ts";
import { addr, mailBody, mailHeader, mailMeta, recipients } from "../mail-note.ts";
import { isInlineImage, MAX_ATTACHMENT_BYTES, PROTECTED_LOCKED, readAttachments, TOO_LARGE, type AttachmentInput, type AttachmentOutcome, type MarkdownConverter } from "./attachments.ts";
import { detectMip } from "./mip-detect.ts";
import { decodeCodePage, type MipResolver, type RpmsgContents } from "./mip.ts";
import { buildMailContent } from "./note.ts";
import type { MailPolicy } from "./policy.ts";
import { rtfToText } from "./rtf.ts";
import { triageMail, type DecisionModel, type MailDecision } from "./triage.ts";

/** The Workers AI binding as the mail pipeline uses it: Clef for triage, `toMarkdown` for attachments. */
export type MailAi = DecisionModel & MarkdownConverter;

export interface MailContext {
  policy: MailPolicy;
  ai?: MailAi | undefined;
  mip: MipResolver;
}

/** One mail that is worth a note. */
export interface MailCapture {
  title: string;
  content: string;
  tags: string[];
  sentAt: number | null;
  decision: MailDecision;
}

const NO_NAME = "(이름 없음)";

function toInput(a: Attachment): AttachmentInput {
  // postal-mime hands out an ArrayBuffer by default, which is viewed without a copy.
  const bytes = typeof a.content === "string" ? new TextEncoder().encode(a.content) : a.content instanceof ArrayBuffer ? new Uint8Array(a.content) : new Uint8Array(a.content);
  return { name: a.filename?.trim() || NO_NAME, mimeType: a.mimeType, bytes, inline: isInlineImage(a) };
}

function rpmsgBody({ bodyType, body, codePage }: RpmsgContents): string {
  const text = decodeCodePage(body, codePage);
  if (bodyType === "html") return htmlToText(text);
  if (bodyType === "rtf") return rtfToText(text);
  return bodyType === "text" ? text.trim() : "";
}

async function openRpmsg(file: AttachmentInput, resolveMip: MipResolver): Promise<RpmsgContents | null> {
  try {
    return (await (await resolveMip())?.inspectRpmsg(file.bytes)) ?? null;
  } catch (error) {
    console.error("MIP could not open the protected mail", error instanceof Error ? error.message : error);
    return null;
  }
}

/**
 * The part of a mail pipeline that both IMAP and Microsoft 365 share, after each has parsed its raw MIME: decrypt a
 * protected mail, triage it, read its attachments, and build the note text. Returns null when triage drops the mail.
 */
export async function captureMail(mail: Email, ctx: MailContext): Promise<MailCapture | null> {
  const meta = mailMeta(mail);
  let body = mailBody(mail);
  let files = mail.attachments.map(toInput);
  let protectedMail: "decrypted" | undefined;
  const locked: AttachmentOutcome[] = [];

  const rpmsg = files.find((f) => detectMip(f) === "mail");
  if (rpmsg) {
    files = files.filter((f) => f !== rpmsg);
    // The attachment cap applies before the container too: the decrypted contents come back into this isolate.
    const tooLarge = rpmsg.bytes.length > MAX_ATTACHMENT_BYTES;
    const opened = tooLarge ? null : await openRpmsg(rpmsg, ctx.mip);
    if (opened) {
      protectedMail = "decrypted";
      body = rpmsgBody(opened).slice(0, 80_000);
      files = [...opened.attachments.map((a) => ({ name: a.name || NO_NAME, mimeType: "application/octet-stream", bytes: a.data })), ...files];
    } else {
      locked.push({ name: rpmsg.name, kind: "skipped", note: tooLarge ? TOO_LARGE : PROTECTED_LOCKED });
    }
  }

  const listed = files.filter((f) => !f.inline);
  const decision = await triageMail(
    {
      from: addr(mail.from),
      to: recipients(mail),
      subject: meta.title,
      date: mail.date ?? "",
      automatedHeuristic: meta.automated,
      attachmentNames: listed.map((f) => f.name),
      body,
    },
    ctx.policy,
    ctx.ai,
  );
  if (!decision.keep) return null;

  const attachments = ctx.policy.attachments
    ? await readAttachments(files, { converter: ctx.ai, mip: ctx.mip })
    : listed.map((f): AttachmentOutcome => ({ name: f.name, kind: "skipped", note: "건너뜀 (첨부 읽기 꺼짐)" }));

  return {
    title: meta.title,
    content: buildMailContent({ header: mailHeader(mail), body, ...(protectedMail ? { protectedMail } : {}), attachments: [...locked, ...attachments] }),
    tags: decision.category ? ["email", `mail:${decision.category}`] : ["email"],
    sentAt: meta.sentAt,
    decision,
  };
}

/** Parses raw RFC 822 bytes. Loaded on first use, because most syncs have nothing new to parse. */
export async function parseMail(raw: Uint8Array | ArrayBuffer): Promise<Email> {
  const { default: PostalMime } = await import("postal-mime");
  return PostalMime.parse(raw);
}
