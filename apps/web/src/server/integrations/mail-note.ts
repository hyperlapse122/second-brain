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

export const addr = (a: { name?: string; address?: string } | undefined) =>
  a ? (a.name && a.address ? `${a.name} <${a.address}>` : (a.address ?? a.name ?? "")) : "";

export const recipients = (mail: Email) => (mail.to?.length ? mail.to.map(addr).join(", ") : "");

/** The From, To, and Date lines every mail note starts with. */
export function mailHeader(mail: Email): string {
  return [`From: ${addr(mail.from)}`, recipients(mail) ? `To: ${recipients(mail)}` : "", mail.date ? `Date: ${mail.date}` : ""].filter(Boolean).join("\n");
}

export const mailBody = (mail: Email): string => (mail.text?.trim() || (mail.html ? htmlToText(mail.html) : "")).slice(0, 80_000);

export function mailMeta(mail: Email) {
  const sentAt = mail.date ? Date.parse(mail.date) : NaN;
  return {
    messageId: mail.messageId?.trim() || null,
    title: (mail.subject ?? "").trim() || "(no subject)",
    sentAt: Number.isFinite(sentAt) ? sentAt : null,
    from: mail.from?.address?.toLowerCase() ?? "",
    automated: isAutomatedMail(mail.headers, mail.from?.address),
  };
}

export function mailToNote(mail: Email): MailNote {
  const body = mailBody(mail);
  const meta = mailHeader(mail);
  return { ...mailMeta(mail), content: body ? `${meta}\n\n${body}` : meta };
}
