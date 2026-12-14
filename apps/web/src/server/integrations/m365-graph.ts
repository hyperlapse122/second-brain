import type { Email } from "postal-mime";

export const GRAPH = "https://graph.microsoft.com/v1.0";
const DAY = 86_400_000;
export const FIRST_RUN_LOOKBACK_DAYS = 3;
/** A message above this is not read whole; its note is built from the list entry instead. The same cap as IMAP's. */
export const MAX_MIME_BYTES = 10_000_000;
/** Pages one run may walk to get past messages it already handled. */
const MAX_PAGES = 10;

export interface GraphMessage {
  id: string;
  internetMessageId?: string;
  receivedDateTime: string;
  subject?: string | null;
  from?: { emailAddress?: { name?: string; address?: string } } | null;
  bodyPreview?: string | null;
}

/**
 * Where the inbox walk stands. Graph stamps `receivedDateTime` to the second, so two messages can share one stamp.
 * `since` is the newest stamp handled and `atSince` the ids handled at exactly that stamp; the next page asks for
 * `ge since` and drops those ids, so nothing is skipped and nothing is handled twice.
 */
export interface GraphCursor {
  since: string;
  atSince: string[];
}

export const toGraphTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function readCursor(raw: Record<string, unknown>, now: number): GraphCursor {
  const since = typeof raw.since === "string" && Number.isFinite(Date.parse(raw.since)) ? raw.since : null;
  if (!since) return { since: toGraphTime(now - FIRST_RUN_LOOKBACK_DAYS * DAY), atSince: [] };
  return { since, atSince: Array.isArray(raw.atSince) ? raw.atSince.filter((id): id is string => typeof id === "string") : [] };
}

/** The oldest unhandled messages first, so a backlog drains over several runs the way IMAP's UID order does. */
export function inboxUrl(cursor: GraphCursor, limit: number): string {
  const q = [
    ["$filter", `receivedDateTime ge ${cursor.since}`],
    ["$orderby", "receivedDateTime asc"],
    ["$top", String(Math.min(50, limit + cursor.atSince.length))],
    ["$select", "id,internetMessageId,receivedDateTime,subject,from,bodyPreview"],
  ];
  return `${GRAPH}/me/mailFolders/inbox/messages?${q.map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join("&")}`;
}

export const mimeUrl = (id: string) => `${GRAPH}/me/messages/${encodeURIComponent(id)}/$value`;

/** Drops what an earlier run handled at the cursor's stamp, then takes at most `limit`. */
export function selectFresh(cursor: GraphCursor, page: readonly GraphMessage[], limit: number): GraphMessage[] {
  return page.filter((m) => !(m.receivedDateTime === cursor.since && cursor.atSince.includes(m.id))).slice(0, limit);
}

export interface GraphPage {
  value?: GraphMessage[];
  "@odata.nextLink"?: string;
}

/**
 * Up to `limit` unhandled messages, oldest first. A page can hold nothing but messages already handled at the
 * cursor's stamp (more than a page share one second), so it follows `@odata.nextLink` until it has enough.
 */
export async function listFresh(cursor: GraphCursor, limit: number, getPage: (url: string) => Promise<GraphPage>): Promise<GraphMessage[]> {
  const fresh: GraphMessage[] = [];
  let url: string | undefined = inboxUrl(cursor, limit);
  for (let pages = 0; url && fresh.length < limit && pages < MAX_PAGES; pages++) {
    const page = await getPage(url);
    fresh.push(...selectFresh(cursor, page.value ?? [], limit - fresh.length));
    url = page["@odata.nextLink"];
  }
  return fresh;
}

export function advance(cursor: GraphCursor, message: GraphMessage): GraphCursor {
  if (message.receivedDateTime === cursor.since) return { since: cursor.since, atSince: [...cursor.atSince, message.id] };
  // Only ever forward: a message older than the cursor (a late arrival) must not rewind it.
  if (Date.parse(message.receivedDateTime) < Date.parse(cursor.since)) return cursor;
  return { since: message.receivedDateTime, atSince: [message.id] };
}

/** The Message-ID header, as an IMAP mailbox would carry it, so a mail has one identity whichever way it is read. */
export const externalIdOf = (m: GraphMessage) => m.internetMessageId?.trim() || `m365:${m.id}`;

/** A stand-in mail for one too large to download: the list entry's own fields and its preview. */
export function previewMail(m: GraphMessage): Email {
  const address = m.from?.emailAddress;
  return {
    headers: [],
    headerLines: [],
    from: { name: address?.name ?? "", address: address?.address ?? "" },
    subject: m.subject ?? "",
    date: m.receivedDateTime,
    text: `${(m.bodyPreview ?? "").trim()}\n\n(메일이 너무 커서 본문과 첨부를 읽지 못했습니다)`.trim(),
    attachments: [],
  };
}

/** Reads a response body up to `max` bytes; null when it is larger. */
export async function readCapped(response: Response, max: number): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (declared > max) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}
