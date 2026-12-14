import type { Attachment, Email } from "postal-mime";
import { htmlToText } from "../mail-filter.ts";
import { addr, mailBody, mailHeader, mailMeta, recipients } from "../mail-note.ts";
import { isInlineImage, MAX_ATTACHMENT_BYTES, PROTECTED_LOCKED, readAttachments, TOO_LARGE, type AttachmentInput, type AttachmentOutcome, type MarkdownConverter } from "./attachments.ts";
import { detectMip } from "./mip-detect.ts";
import { decodeCodePage, type MipResolver, type RpmsgContents } from "./mip.ts";
import { buildMailNote, buildMailOriginal } from "./note.ts";
import type { MailPolicy } from "./policy.ts";
import { rtfToText } from "./rtf.ts";
import { summarizeMail, type MailSummarizer } from "./summary.ts";
import { triageMail, type DecisionModel, type MailDecision } from "./triage.ts";

/** The Workers AI binding as the mail pipeline uses it: Clef for triage, `toMarkdown` for attachments. */
export type MailAi = DecisionModel & MarkdownConverter;

export interface MailContext {
  policy: MailPolicy;
  ai?: MailAi | undefined;
  mip: MipResolver;
  /** Writes the note's summary from the whole mail; without one, the note keeps the start of the body. */
  summarize?: MailSummarizer | undefined;
}

/** One mail that is worth a note. */
export interface MailCapture {
  title: string;
  /** The note text: the header, where the original lives, a summary, and the list of attachments. */
  content: string;
  /** The whole mail as text, with every attachment read. Never stored; summaries and the LLM work from it. */
  original: string;
  tags: string[];
  sentAt: number | null;
  decision: MailDecision;
}

/** How the note points back at the mail: its id, and a page that opens it when the provider has one. */
export interface MailLink {
  id: string;
  url: string | null;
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

interface OpenedMail {
  meta: ReturnType<typeof mailMeta>;
  body: string;
  files: AttachmentInput[];
  protectedMail?: "decrypted";
  /** A protected mail that could not be opened; listed with the attachments. */
  locked: AttachmentOutcome[];
}

/** Decrypts a protected mail (an rpmsg) into its body and attachments; any other mail passes through. */
async function openMail(mail: Email, ctx: MailContext): Promise<OpenedMail> {
  const opened: OpenedMail = { meta: mailMeta(mail), body: mailBody(mail), files: mail.attachments.map(toInput), locked: [] };
  const rpmsg = opened.files.find((f) => detectMip(f) === "mail");
  if (!rpmsg) return opened;
  opened.files = opened.files.filter((f) => f !== rpmsg);
  // The attachment cap applies before the container too: the decrypted contents come back into this isolate.
  const tooLarge = rpmsg.bytes.length > MAX_ATTACHMENT_BYTES;
  const contents = tooLarge ? null : await openRpmsg(rpmsg, ctx.mip);
  if (!contents) {
    opened.locked.push({ name: rpmsg.name, kind: "skipped", note: tooLarge ? TOO_LARGE : PROTECTED_LOCKED });
    return opened;
  }
  opened.protectedMail = "decrypted";
  opened.body = rpmsgBody(contents).slice(0, 80_000);
  opened.files = [...contents.attachments.map((a) => ({ name: a.name || NO_NAME, mimeType: "application/octet-stream", bytes: a.data })), ...opened.files];
  return opened;
}

async function readFiles({ files, locked }: OpenedMail, ctx: MailContext): Promise<AttachmentOutcome[]> {
  const read = ctx.policy.attachments
    ? await readAttachments(files, { converter: ctx.ai, mip: ctx.mip })
    : files.filter((f) => !f.inline).map((f): AttachmentOutcome => ({ name: f.name, kind: "skipped", note: "건너뜀 (첨부 읽기 꺼짐)" }));
  return [...locked, ...read];
}

const originalText = (mail: Email, opened: OpenedMail, attachments: AttachmentOutcome[]) =>
  buildMailOriginal({ header: mailHeader(mail), body: opened.body, ...(opened.protectedMail ? { protectedMail: opened.protectedMail } : {}), attachments });

/**
 * The part of a mail pipeline that both IMAP and Microsoft 365 share, after each has parsed its raw MIME: decrypt a
 * protected mail, triage it, read its attachments, summarize the whole of it, and build the note text. Returns null
 * when triage drops the mail.
 */
export async function captureMail(mail: Email, ctx: MailContext, link: MailLink): Promise<MailCapture | null> {
  const opened = await openMail(mail, ctx);
  const decision = await triageMail(
    {
      from: addr(mail.from),
      to: recipients(mail),
      subject: opened.meta.title,
      date: mail.date ?? "",
      automatedHeuristic: opened.meta.automated,
      attachmentNames: opened.files.filter((f) => !f.inline).map((f) => f.name),
      body: opened.body,
    },
    ctx.policy,
    ctx.ai,
  );
  if (!decision.keep) return null;

  const attachments = await readFiles(opened, ctx);
  const original = originalText(mail, opened, attachments);
  const summary = await summarizeMail({ subject: opened.meta.title, body: opened.body, original }, ctx.summarize);
  return {
    title: opened.meta.title,
    content: buildMailNote({
      header: mailHeader(mail),
      link,
      summary,
      ...(opened.protectedMail ? { protectedMail: opened.protectedMail } : {}),
      attachments,
    }),
    original,
    tags: decision.category ? ["email", `mail:${decision.category}`] : ["email"],
    sentAt: opened.meta.sentAt,
    decision,
  };
}

/** The whole mail as text, read again from its source: what `captureMail` summarized, without the triage. */
export async function renderOriginal(mail: Email, ctx: MailContext): Promise<string> {
  const opened = await openMail(mail, ctx);
  return originalText(mail, opened, await readFiles(opened, ctx));
}

/** Parses raw RFC 822 bytes. Loaded on first use, because most syncs have nothing new to parse. */
export async function parseMail(raw: Uint8Array | ArrayBuffer): Promise<Email> {
  const { default: PostalMime } = await import("postal-mime");
  return PostalMime.parse(raw);
}
