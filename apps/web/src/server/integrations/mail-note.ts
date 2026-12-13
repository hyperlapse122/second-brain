import type { Email } from "postal-mime";
import { htmlToText, isAutomatedMail } from "./mail-filter.ts";

export interface MailNote {
  messageId: string | null;
  title: string;
  content: string;
  sentAt: number | null;
  from: string;
  automated: boolean;
}

const addr = (a: { name?: string; address?: string } | undefined) =>
  a ? (a.name && a.address ? `${a.name} <${a.address}>` : (a.address ?? a.name ?? "")) : "";

export function mailToNote(mail: Email): MailNote {
  const body = (mail.text?.trim() || (mail.html ? htmlToText(mail.html) : "")).slice(0, 80_000);
  const sentAt = mail.date ? Date.parse(mail.date) : NaN;
  const from = addr(mail.from);
  const meta = [`From: ${from}`, mail.to?.length ? `To: ${mail.to.map(addr).join(", ")}` : "", mail.date ? `Date: ${mail.date}` : ""]
    .filter(Boolean)
    .join("\n");
  return {
    messageId: mail.messageId?.trim() || null,
    title: (mail.subject ?? "").trim() || "(no subject)",
    content: body ? `${meta}\n\n${body}` : meta,
    sentAt: Number.isFinite(sentAt) ? sentAt : null,
    from: mail.from?.address?.toLowerCase() ?? "",
    automated: isAutomatedMail(mail.headers, mail.from?.address),
  };
}
