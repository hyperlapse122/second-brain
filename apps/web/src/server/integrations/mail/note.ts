import type { AttachmentOutcome } from "./attachments.ts";

export const MAX_ATTACHMENT_CHARS = 20_000;
export const MAX_ATTACHMENTS_CHARS = 60_000;

export interface MailOriginal {
  /** The From, To, and Date lines. */
  header: string;
  body: string;
  /** Set when the mail itself was MIP protected (an rpmsg). */
  protectedMail?: "decrypted" | undefined;
  attachments: readonly AttachmentOutcome[];
}

const DECRYPTED_MAIL = "(MIP 보호 메일 → 복호화됨)";
const DECRYPTED_FILE = " (MIP 보호 → 복호화됨)";

/** A file name is untrusted text that becomes a heading, so it stays on one line. */
const headingName = (name: string) => name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120) || "(이름 없음)";

/**
 * The whole of one mail as text: the header, the body, and an attachments section with a budget per file and in total.
 * It is never stored; the LLM reads it when it summarizes the mail or answers from it.
 */
export function buildMailOriginal({ header, body, protectedMail, attachments }: MailOriginal): string {
  const parts = [protectedMail ? `${header}\n${DECRYPTED_MAIL}` : header];
  if (body) parts.push(body);
  if (attachments.length) {
    let budget = MAX_ATTACHMENTS_CHARS;
    const sections = attachments.map((a) => {
      const name = headingName(a.name);
      if (a.kind === "skipped") return `### ${name} — ${a.note}`;
      const label = a.mip ? DECRYPTED_FILE : "";
      const text = a.markdown.trim();
      if (!text) return `### ${name}${label} — 건너뜀 (내용 없음)`;
      if (budget < 200) return `### ${name}${label} — 건너뜀 (분량 초과)`;
      const cap = Math.min(MAX_ATTACHMENT_CHARS, budget);
      const clipped = text.length > cap ? `${text.slice(0, cap)}\n…(이하 생략)` : text;
      budget -= Math.min(text.length, cap);
      return `### ${name}${label}\n${clipped}`;
    });
    parts.push(`## 첨부\n${sections.join("\n")}`);
  }
  return parts.join("\n\n");
}

/** How a note points back at its mail: the mail's id, and a page that opens it when the provider has one. */
export interface MailLink {
  id: string;
  url: string | null;
}

export interface MailNote {
  header: string;
  link: MailLink;
  summary: string;
  protectedMail?: "decrypted" | undefined;
  attachments: readonly AttachmentOutcome[];
}

/** One attachment as the note lists it: the name and what became of it, without its text. */
function attachmentLine(a: AttachmentOutcome): string {
  const name = headingName(a.name);
  if (a.kind === "skipped") return `- ${name} — ${a.note}`;
  return `- ${name}${a.mip ? DECRYPTED_FILE : ""}${a.markdown.trim() ? "" : " — 내용 없음"}`;
}

/**
 * The stored note of one mail. It holds a summary instead of the mail itself, so a long mail never overflows a note,
 * and it names the mail so its original can be read again.
 */
export function buildMailNote({ header, link, summary, protectedMail, attachments }: MailNote): string {
  const where = [`메일 ID: ${link.id}`, link.url ? `원본: ${link.url}` : "", protectedMail ? DECRYPTED_MAIL : ""].filter(Boolean);
  const parts = [`${header}\n${where.join("\n")}`, `## 요약\n${summary.trim() || "(본문 없음)"}`];
  if (attachments.length) parts.push(`## 첨부\n${attachments.map(attachmentLine).join("\n")}`);
  return parts.join("\n\n");
}
