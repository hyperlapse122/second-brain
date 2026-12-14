import type { AttachmentOutcome } from "./attachments.ts";

export const MAX_ATTACHMENT_CHARS = 20_000;
export const MAX_ATTACHMENTS_CHARS = 60_000;

export interface MailContent {
  /** The From, To, and Date lines. */
  header: string;
  body: string;
  /** Set when the mail itself was MIP protected (an rpmsg). */
  protectedMail?: "decrypted";
  attachments: readonly AttachmentOutcome[];
}

/** A file name is untrusted text that becomes a heading, so it stays on one line. */
const headingName = (name: string) => name.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 120) || "(이름 없음)";

/** The note text of one mail: the header, the body, and an attachments section with a budget per file and in total. */
export function buildMailContent({ header, body, protectedMail, attachments }: MailContent): string {
  const parts = [protectedMail ? `${header}\n(MIP 보호 메일 → 복호화됨)` : header];
  if (body) parts.push(body);
  if (attachments.length) {
    let budget = MAX_ATTACHMENTS_CHARS;
    const sections = attachments.map((a) => {
      const name = headingName(a.name);
      if (a.kind === "skipped") return `### ${name} — ${a.note}`;
      const label = a.mip ? " (MIP 보호 → 복호화됨)" : "";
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
