/**
 * Cloudflare Email Routing checks SPF, DKIM, and DMARC and prepends one `Authentication-Results`
 * field before the Worker runs. Only that first field is trusted: any later one came with the
 * message and can say anything.
 */

export interface MailHeader {
  key: string;
  value: string;
}

export const CLOUDFLARE_AUTHSERV_ID = "mx.cloudflare.net";

interface MethodResult {
  method: string;
  result: string;
  props: Map<string, string>;
}

/**
 * Splits a field value at `;`, dropping RFC 5322 comments (which may nest and may hold `;` or `=`).
 * Quoted strings are kept whole, so a `;` inside one does not split.
 */
function segments(value: string): string[] {
  const out: string[] = [""];
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (depth > 0) {
      if (c === "\\") i++;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    } else if (quoted) {
      out[out.length - 1] += c;
      if (c === "\\") out[out.length - 1] += value[++i] ?? "";
      else if (c === '"') quoted = false;
    } else if (c === "(") depth++;
    else if (c === ";") out.push("");
    else {
      if (c === '"') quoted = true;
      out[out.length - 1] += c;
    }
  }
  return out;
}

const PAIR = /([A-Za-z0-9_.\-/]+)\s*=\s*("(?:[^"\\]|\\.)*"|[^\s;]+)/g;

/** Parses one `Authentication-Results` field value (RFC 8601). Null when it has no authserv-id. */
export function parseAuthResults(value: string): { authservId: string; results: MethodResult[] } | null {
  const [head, ...rest] = segments(value);
  const authservId = head?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!authservId) return null;
  const results: MethodResult[] = [];
  for (const segment of rest) {
    const pairs = [...segment.matchAll(PAIR)].map(([, k, v]) => [k!.toLowerCase(), v!.replace(/^"|"$/g, "").toLowerCase()] as const);
    const [first, ...props] = pairs;
    if (!first) continue;
    results.push({ method: first[0].split("/")[0]!, result: first[1], props: new Map(props) });
  }
  return { authservId, results };
}

const domainOf = (address: string | undefined) => address?.trim().toLowerCase().split("@").pop()?.replace(/\.$/, "") || null;

const aligned = (a: string, b: string) => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);

function proves(r: MethodResult, fromDomain: string): boolean {
  if (r.result !== "pass") return false;
  switch (r.method) {
    case "dmarc":
      return r.props.get("header.from") === fromDomain;
    case "dkim": {
      const d = r.props.get("header.d") ?? domainOf(r.props.get("header.i"));
      return d ? aligned(d, fromDomain) : false;
    }
    case "spf": {
      const d = domainOf(r.props.get("smtp.mailfrom"));
      return d ? aligned(d, fromDomain) : false;
    }
    default:
      return false;
  }
}

export function senderAllowed(allow: readonly string[], sender: string): boolean {
  const address = sender.trim().toLowerCase();
  return allow.some((entry) => (entry.startsWith("@") ? address.endsWith(entry) : address === entry));
}

export function senderAuthenticated(headers: readonly MailHeader[], from: string): boolean {
  const fromDomain = domainOf(from);
  const field = headers.find((h) => h.key.toLowerCase() === "authentication-results");
  const parsed = field ? parseAuthResults(field.value) : null;
  if (!fromDomain || !parsed || parsed.authservId !== CLOUDFLARE_AUTHSERV_ID) return false;
  return parsed.results.some((r) => proves(r, fromDomain));
}

export function rejectReason(headers: readonly MailHeader[], from: string, allow: readonly string[]): string | null {
  if (!from || !senderAllowed(allow, from)) return "Sender not allowed";
  if (!senderAuthenticated(headers, from)) return "Sender authentication failed";
  return null;
}
