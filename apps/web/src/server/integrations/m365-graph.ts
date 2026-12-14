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
  /** Opens the mail in Outlook on the web. */
  webLink?: string | null;
  parentFolderId?: string;
}

/**
 * Where the inbox walk stands. Graph stamps `receivedDateTime` to the second, so two messages can share one stamp.
 * `since` is the newest stamp handled and `atSince` the ids handled at exactly that stamp; the next page asks for
 * `ge since` and drops those ids, so nothing is skipped and nothing is handled twice.
 */
export interface GraphCursor {
  since: string;
  atSince: string[];
  /** Ids in `atSince` are immutable ids. A cursor saved before holds regular ids, which a listing no longer returns. */
  ids: "immutable";
}

export const toGraphTime = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

export function readCursor(raw: Record<string, unknown>, now: number): GraphCursor {
  const since = typeof raw.since === "string" && Number.isFinite(Date.parse(raw.since)) ? raw.since : null;
  if (!since) return { since: toGraphTime(now - FIRST_RUN_LOOKBACK_DAYS * DAY), atSince: [], ids: "immutable" };
  const atSince = Array.isArray(raw.atSince) ? raw.atSince.filter((id): id is string => typeof id === "string") : [];
  // Regular ids cannot be matched against immutable ones. Messages at the old stamp are listed again; the mirror
  // already has each one with a Message-ID, which is safer than skipping the second and losing one not yet handled.
  if (raw.ids !== "immutable") return { since, atSince: [], ids: "immutable" };
  return { since, atSince, ids: "immutable" };
}

/** The oldest unhandled messages first, so a backlog drains over several runs the way IMAP's UID order does. */
export function inboxUrl(cursor: GraphCursor, limit: number): string {
  const q = [
    ["$filter", `receivedDateTime ge ${cursor.since}`],
    ["$orderby", "receivedDateTime asc"],
    ["$top", String(Math.min(50, limit + cursor.atSince.length))],
    ["$select", "id,internetMessageId,receivedDateTime,subject,from,bodyPreview,webLink"],
  ];
  return `${GRAPH}/me/mailFolders/inbox/messages?${q.map(([k, v]) => `${k}=${encodeURIComponent(v!)}`).join("&")}`;
}

export const mimeUrl = (id: string) => `${GRAPH}/me/messages/${encodeURIComponent(id)}/$value`;

const MESSAGE_FIELDS = "id,internetMessageId,receivedDateTime,subject,from,bodyPreview,webLink,parentFolderId";

/** One message wherever it is filed. With immutable ids, the id survives a move to another folder. */
export const messageUrl = (id: string) => `${GRAPH}/me/messages/${encodeURIComponent(id)}?$select=${MESSAGE_FIELDS}`;

/** Finds a message by its Message-ID header, for a mail mirrored before its Graph id was kept. */
export const byInternetIdUrl = (internetMessageId: string) =>
  `${GRAPH}/me/messages?$filter=${encodeURIComponent(`internetMessageId eq '${internetMessageId.replace(/'/g, "''")}'`)}&$select=${MESSAGE_FIELDS}&$top=10`;

/** Folders whose messages are deleted as far as the brain is concerned, by well-known name. */
export const DISCARD_FOLDER_URLS = ["deleteditems", "junkemail"].map((name) => `${GRAPH}/me/mailFolders/${name}?$select=id`);

/** Asks Graph for ids that do not change when a message moves between folders. */
export const IMMUTABLE_IDS = { prefer: 'IdType="ImmutableId"' } as const;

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
  if (message.receivedDateTime === cursor.since) return { ...cursor, atSince: [...cursor.atSince, message.id] };
  // Only ever forward: a message older than the cursor (a late arrival) must not rewind it.
  if (Date.parse(message.receivedDateTime) < Date.parse(cursor.since)) return cursor;
  return { ...cursor, since: message.receivedDateTime, atSince: [message.id] };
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
