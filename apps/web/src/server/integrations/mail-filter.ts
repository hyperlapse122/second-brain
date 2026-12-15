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

const ANCHOR = /<a\s(?:[^<>]*?\s)?href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s<>]+))[^<>]*>((?:(?!<a[\s>])[\s\S])*?)<\/a>/gi;
const decodeAmp = (s: string) => s.replace(/&(?:amp|#0*38|#x0*26);/gi, "&");

/** The address a Defender Safe Links wrapper points at, so readers see the real host. Any other URL is returned as it is. */
function unwrapSafeLink(href: string): string {
  try {
    const url = new URL(href);
    if (!url.hostname.toLowerCase().endsWith(".safelinks.protection.outlook.com")) return href;
    const target = url.searchParams.get("url");
    return target && /^https?:\/\//i.test(target) ? target : href;
  } catch {
    return href;
  }
}

/** `text (url)` for an http(s) link whose visible text is not already the URL, so the target survives tag stripping. Other schemes and anchors keep the text alone. */
function anchorText(_: string, dq: string | undefined, sq: string | undefined, bare: string | undefined, inner: string): string {
  const href = unwrapSafeLink(decodeAmp((dq ?? sq ?? bare ?? "").trim()));
  if (!/^https?:\/\//i.test(href)) return inner;
  const visible = decodeAmp(inner.replace(/<[^<>]+>/g, "")).trim();
  if (visible === "") return href;
  if (visible === href || visible === href.replace(/^https?:\/\//i, "")) return inner;
  return `${inner} (${href})`;
}

/** Plain text of an HTML body. Link targets are kept as `text (url)`. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, "")
    .replace(ANCHOR, anchorText)
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h[1-6])>/gi, "\n")
    .replace(/<[^<>]+>/g, "")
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
