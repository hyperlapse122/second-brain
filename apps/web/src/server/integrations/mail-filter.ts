export interface MailHeader {
  key: string;
  value: string;
}

const BULK_HEADERS = ["list-unsubscribe", "list-id", "list-post", "x-auto-response-suppress", "x-autoreply", "x-autorespond", "feedback-id", "x-campaign", "x-mailchimp-id", "x-mailgun-sid", "x-sg-eid", "x-ses-outgoing"];
const AUTOMATED_LOCAL_PART = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon|postmaster|notifications?|bounces?|alerts?)([+._-].*)?$/i;

export function isAutomatedMail(headers: readonly MailHeader[], fromAddress: string | undefined): boolean {
  const get = (name: string) => headers.find((h) => h.key.toLowerCase() === name)?.value.trim().toLowerCase();
  if (headers.some((h) => BULK_HEADERS.includes(h.key.toLowerCase()))) return true;
  const precedence = get("precedence");
  if (precedence && ["bulk", "list", "junk", "auto_reply"].includes(precedence)) return true;
  const autoSubmitted = get("auto-submitted");
  if (autoSubmitted && autoSubmitted !== "no") return true;
  if (get("x-spam-flag") === "yes") return true;
  const local = fromAddress?.split("@")[0];
  return Boolean(local && AUTOMATED_LOCAL_PART.test(local));
}

export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
