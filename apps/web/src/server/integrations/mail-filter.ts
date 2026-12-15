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

/** `text (url)` for an http(s) link whose visible text is not already the URL. Other schemes and anchors keep the text alone. */
function linkText(rawHref: string, inner: string): string {
  const decoded = decodeAmp(rawHref.trim());
  if (!/^https?:\/\//i.test(decoded)) return inner;
  const href = unwrapSafeLink(decoded);
  const visible = decodeAmp(inner).trim().replace(/\/$/, "");
  if (visible === "") return href;
  const bare = href.replace(/\/$/, "");
  if (visible === bare || visible === bare.replace(/^https?:\/\//i, "")) return inner;
  return `${inner.trimEnd()} (${href})`;
}

/** Elements whose content is never text. */
const HIDDEN = new Set(["style", "script", "head"]);
const BLOCK_END = /^(p|div|tr|li|h[1-6])$/;
/** Each attempt matches at its first `href=`; an unclosed quote takes the rest of the tag, so nothing backtracks. */
const HREF = /(?:^|\s)href\s*=\s*(?:"([^"]*)"?|'([^']*)'?|([^\s>]+))/i;

const trimLineEnd = (line: string) => {
  let end = line.length;
  while (end > 0 && (line[end - 1] === " " || line[end - 1] === "\t")) end--;
  return line.slice(0, end);
};

/**
 * Plain text of an HTML body, with link targets kept as `text (url)`. Mail HTML is untrusted, so this is one left-to-right
 * scan: every character is read a bounded number of times and no pattern can backtrack across the body.
 */
export function htmlToText(html: string): string {
  // ASCII-only lowercasing keeps every index valid in `html` too; `toLowerCase` lengthens İ.
  const lower = html.replace(/[A-Z]+/g, (s) => s.toLowerCase());
  /** The next `>` at or after a position, found once and reused until the scan passes it. */
  let gt = -2;
  const gtFrom = (from: number) => {
    if (gt === -1 || gt >= from) return gt;
    gt = html.indexOf(">", from);
    return gt;
  };
  /** Where each hidden element's next closing tag is, or -1 once none is left. */
  const closers = new Map<string, number>();
  const closerAfter = (name: string, from: number) => {
    const known = closers.get(name);
    if (known !== undefined && (known === -1 || known >= from)) return known;
    let found = lower.indexOf(`</${name}`, from);
    // `</head` must not match `</header`.
    while (found !== -1 && /[a-z0-9]/.test(lower[found + name.length + 2] ?? "")) found = lower.indexOf(`</${name}`, found + 1);
    closers.set(name, found);
    return found;
  };

  const out: string[] = [];
  let link: { href: string; start: number } | null = null;
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      // From `open + 2`, so `<!-->` and `<!--->` are the empty comments the HTML spec makes them.
      const close = html.indexOf("-->", open + 2);
      if (close === -1) break;
      at = close + 3;
      continue;
    }
    // As in HTML, `<` opens a tag only before a letter, `/` or `!`; otherwise, or with no `>` left, it is text.
    const end = /[a-z/!]/i.test(html[open + 1] ?? "") ? gtFrom(open + 1) : -1;
    if (end === -1) {
      out.push("<");
      at = open + 1;
      continue;
    }
    at = end + 1;
    const body = html.slice(open + 1, end);
    const closing = body.startsWith("/");
    const name = /^\/?([a-z][a-z0-9]*)(?:[\s/]|$)/i.exec(body)?.[1]?.toLowerCase() ?? "";
    if (!closing && HIDDEN.has(name)) {
      const close = closerAfter(name, at);
      if (close !== -1) {
        const closeEnd = gtFrom(close);
        at = closeEnd === -1 ? html.length : closeEnd + 1;
      }
    } else if (name === "br" || (closing && BLOCK_END.test(name))) {
      out.push("\n");
    } else if (name === "a" && !closing) {
      const href = HREF.exec(body.slice(1));
      link = href ? { href: href[1] ?? href[2] ?? href[3] ?? "", start: out.length } : null;
    } else if (name === "a" && link) {
      out.push(linkText(link.href, out.splice(link.start).join("")));
      link = null;
    }
  }

  return out
    .join("")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .split("\n")
    .map(trimLineEnd)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
