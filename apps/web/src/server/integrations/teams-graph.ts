import { seoulDate, seoulMinute } from "../../shared/seoul.ts";
import { htmlToText } from "./mail-filter.ts";
import { FIRST_RUN_LOOKBACK_DAYS, GRAPH } from "./m365-graph.ts";

const DAY_MS = 86_400_000;
/** Pages one walk may read, of chats or of one chat's messages (50 each). */
const MAX_PAGES = 10;
/** The most transcript a note keeps. The note's `original` holds the whole day. */
export const MAX_TRANSCRIPT_CHARS = 30_000;

export interface GraphChatMember {
  displayName?: string | null;
  email?: string | null;
}

export interface GraphChat {
  id: string;
  topic?: string | null;
  chatType?: string;
  webUrl?: string | null;
  members?: GraphChatMember[];
  lastMessagePreview?: { createdDateTime?: string } | null;
}

/** `contentType` is `reference` for a file shared from OneDrive or SharePoint; its `contentUrl` is the file's link. */
export interface GraphChatAttachment {
  name?: string | null;
  contentType?: string | null;
  contentUrl?: string | null;
}

export interface GraphChatMessage {
  id: string;
  messageType?: string;
  createdDateTime: string;
  lastModifiedDateTime?: string | null;
  deletedDateTime?: string | null;
  from?: { user?: { displayName?: string | null } | null; application?: { displayName?: string | null } | null } | null;
  body?: { contentType?: string; content?: string | null } | null;
  attachments?: GraphChatAttachment[];
}

export interface Page<T> {
  value?: T[];
  "@odata.nextLink"?: string;
}
export type GetPage = <T>(url: string) => Promise<Page<T>>;
/** Null when Graph answers 404. */
export type FindPage = <T>(url: string) => Promise<Page<T> | null>;

/** Graph stopped finding a chat partway through its pages, so what was read of it is not the whole. */
export class IncompleteChatReadError extends Error {
  override name = "IncompleteChatReadError";
}

/**
 * Where the chat walk stands. `since` is the newest last-message time every chat has been handled up to; `chats` holds
 * the chats handled further than that, each with the newest `lastModifiedDateTime` already mirrored. `cut` names the
 * chats a run left halfway through their changed days: they stay candidates whatever their preview time says, until
 * a run reads their last day (or Graph says the chat is gone or refused). The `since` cleanup keeps the mark of one
 * still cut, as when its last answer came back empty, because that mark is where its unread changes start.
 */
export interface TeamsCursor {
  since: string;
  chats: Record<string, string>;
  cut?: string[];
}

const isTime = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v));

export function readTeamsCursor(raw: Record<string, unknown>, now: number): TeamsCursor {
  const since = isTime(raw.since) ? raw.since : new Date(now - FIRST_RUN_LOOKBACK_DAYS * DAY_MS).toISOString();
  const stored = raw.chats && typeof raw.chats === "object" ? (raw.chats as Record<string, unknown>) : {};
  const cut = Array.isArray(raw.cut) ? raw.cut.filter((id): id is string => typeof id === "string") : [];
  return { since, chats: Object.fromEntries(Object.entries(stored).filter((e): e is [string, string] => isTime(e[1]))), ...(cut.length > 0 ? { cut } : {}) };
}

const query = (params: Array<[string, string]>) => params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");

/** Chats with the newest message first: Graph orders by the last message's time and by nothing else. */
export const chatsUrl = () =>
  `${GRAPH}/me/chats?${query([
    ["$expand", "lastMessagePreview,members"],
    ["$orderby", "lastMessagePreview/createdDateTime desc"],
    ["$top", "50"],
  ])}`;

/** One chat with its members and last message, for a chat the walk no longer reaches. */
export const chatUrl = (chatId: string) => `${GRAPH}/me/chats/${encodeURIComponent(chatId)}?${query([["$expand", "lastMessagePreview,members"]])}`;

const messagesUrl = (chatId: string, orderBy: "lastModifiedDateTime" | "createdDateTime", filter: string) =>
  `${GRAPH}/chats/${encodeURIComponent(chatId)}/messages?${query([
    ["$orderby", `${orderBy} desc`],
    ["$filter", filter],
    ["$top", "50"],
  ])}`;

export const changedUrl = (chatId: string, mark: string) => messagesUrl(chatId, "lastModifiedDateTime", `lastModifiedDateTime gt ${mark}`);
export const dayUrl = (chatId: string, endMs: number) => messagesUrl(chatId, "createdDateTime", `createdDateTime lt ${new Date(endMs).toISOString()}`);

/** Seoul midnight to Seoul midnight: the span of one note. */
export function dayRange(day: string): { start: number; end: number } {
  const start = Date.parse(`${day}T00:00:00+09:00`);
  return { start, end: start + DAY_MS };
}

export interface Candidate {
  chat: GraphChat;
  /** When the chat's newest message was written. */
  previewAt: number;
}

/**
 * The chats with something newer than they were last handled up to, oldest first so a backlog drains in order.
 * `complete` is false when the page cap cut the walk short, so the chats it did not reach are still unseen.
 */
export async function listCandidates(cursor: TeamsCursor, getPage: GetPage): Promise<{ candidates: Candidate[]; complete: boolean }> {
  const since = Date.parse(cursor.since);
  const candidates: Candidate[] = [];
  let url: string | undefined = chatsUrl();
  for (let pages = 0; url && pages < MAX_PAGES; pages++) {
    const page: Page<GraphChat> = await getPage<GraphChat>(url);
    for (const chat of page.value ?? []) {
      const previewAt = Date.parse(chat.lastMessagePreview?.createdDateTime ?? "");
      // A chat with no message yet has no place in the order, so it must not end the walk.
      if (Number.isNaN(previewAt)) continue;
      // Newest first, so the first chat at or before `since` ends the walk.
      if (previewAt <= since) return { candidates: candidates.sort((a, b) => a.previewAt - b.previewAt), complete: true };
      if (previewAt > Date.parse(cursor.chats[chat.id] ?? cursor.since)) candidates.push({ chat, previewAt });
    }
    url = page["@odata.nextLink"];
  }
  return { candidates: candidates.sort((a, b) => a.previewAt - b.previewAt), complete: !url };
}

/** One page of a chat's messages. A 404 on the first page means the chat is gone, so it reads as empty; a later page's chat was there a moment ago. */
async function messagePage(url: string, pagesRead: number, findPage: FindPage): Promise<Page<GraphChatMessage>> {
  const page = await findPage<GraphChatMessage>(url);
  if (page) return page;
  if (pagesRead > 0) throw new IncompleteChatReadError(`Microsoft Graph answered 404 for page ${pagesRead + 1} of a chat's messages`);
  return {};
}

/** Messages of a chat changed (added, edited, deleted) after `mark`, newest change first. `truncated` when the cap cut them off. */
export async function listChanged(chatId: string, mark: string, findPage: FindPage): Promise<{ messages: GraphChatMessage[]; truncated: boolean }> {
  const messages: GraphChatMessage[] = [];
  let url: string | undefined = changedUrl(chatId, mark);
  for (let pages = 0; url && pages < MAX_PAGES; pages++) {
    const page = await messagePage(url, pages, findPage);
    messages.push(...(page.value ?? []));
    url = page["@odata.nextLink"];
  }
  return { messages, truncated: Boolean(url) };
}

/** The Seoul days the given messages were written on, oldest first. */
export const changedDays = (messages: readonly GraphChatMessage[]): string[] =>
  [...new Set(messages.map((m) => Date.parse(m.createdDateTime)).filter(Number.isFinite).map(seoulDate))].sort();

/**
 * The Seoul days of the given changed messages, each with its latest change, ordered by that change (oldest first). A
 * run that reads only the first few days can then move the chat's mark to the last of them: a later day has a later
 * change, so it stays after the mark.
 */
export function changedDaysByChange(messages: readonly GraphChatMessage[]): Array<{ day: string; changedAt: string }> {
  const latest = new Map<string, string>();
  for (const m of messages) {
    const created = Date.parse(m.createdDateTime);
    if (!Number.isFinite(created)) continue;
    const day = seoulDate(created);
    const at = m.lastModifiedDateTime ?? m.createdDateTime;
    const prior = latest.get(day);
    if (prior === undefined || Date.parse(at) > Date.parse(prior)) latest.set(day, at);
  }
  return [...latest].map(([day, changedAt]) => ({ day, changedAt })).sort((a, b) => Date.parse(a.changedAt) - Date.parse(b.changedAt));
}

/** Every message a chat holds for one Seoul day, newest page first. */
export async function listDay(chatId: string, day: string, findPage: FindPage): Promise<GraphChatMessage[]> {
  const { start, end } = dayRange(day);
  const messages: GraphChatMessage[] = [];
  let url: string | undefined = dayUrl(chatId, end);
  for (let pages = 0; url && pages < MAX_PAGES; pages++) {
    const page = await messagePage(url, pages, findPage);
    const items = page.value ?? [];
    messages.push(...items);
    // Newest first: a page that reaches back before the day has all of it.
    if (items.some((m) => Date.parse(m.createdDateTime) < start)) break;
    url = page["@odata.nextLink"];
  }
  return messages.filter((m) => Date.parse(m.createdDateTime) >= start);
}

const senderOf = (m: GraphChatMessage) => m.from?.user?.displayName || m.from?.application?.displayName || "(알 수 없음)";

/** A file shared from OneDrive or SharePoint: its link is what lets a reader open it. */
const sharedFileUrl = (a: GraphChatAttachment): string | null => {
  if (a.contentType !== "reference" || !/^https?:\/\//i.test(a.contentUrl ?? "")) return null;
  // Encoded, so a space in a folder name such as "Microsoft Teams Chat Files" cannot cut the link where a reader stops.
  try {
    return new URL(a.contentUrl!).href;
  } catch {
    return null;
  }
};

function textOf(m: GraphChatMessage): string {
  const content = m.body?.content ?? "";
  const text = (m.body?.contentType === "html" ? htmlToText(content) : content).trim();
  const files = (m.attachments ?? []).flatMap((a) => {
    if (!a.name) return [];
    const url = sharedFileUrl(a);
    return [`[첨부: ${a.name}${url ? ` (${url})` : ""}]`];
  });
  return [text, ...files].filter(Boolean).join(" ");
}

export interface DayTranscript {
  /** One `HH:MM name: text` line per message, in Seoul time, oldest first. */
  text: string;
  firstAt: number;
  /** Messages a person wrote; a bot or app sets `from.application` instead of `from.user`. */
  humanMessages: number;
}

/** Null when the day holds no readable message: system events, deleted messages, and empty ones are not kept. */
export function dayTranscript(messages: readonly GraphChatMessage[]): DayTranscript | null {
  const kept = messages
    .filter((m) => m.messageType === "message" && !m.deletedDateTime)
    .map((m) => ({ m, at: Date.parse(m.createdDateTime), text: textOf(m) }))
    .filter((k) => k.text && Number.isFinite(k.at))
    .sort((a, b) => a.at - b.at);
  if (kept.length === 0) return null;
  const text = kept.map(({ m, at, text }) => `${seoulMinute(at).slice(11)} ${senderOf(m)}: ${text.replace(/\n+/g, "\n  ")}`).join("\n");
  return { text, firstAt: kept[0]!.at, humanMessages: kept.filter(({ m }) => m.from?.user).length };
}

/** The transcript a note stores: whole lines up to the cap, then a marker saying how much was left out. */
export function capTranscript(text: string, cap = MAX_TRANSCRIPT_CHARS): string {
  if (text.length <= cap) return text;
  const cut = text.lastIndexOf("\n", cap);
  const kept = text.slice(0, cut > 0 ? cut : cap);
  const left = text.slice(kept.length).split("\n").length - 1;
  return `${kept}\n… (이후 ${left}줄 생략)`;
}

const MAX_NAMES = 4;

/** The people of a chat other than the owner, matched by mail address. */
function otherNames(chat: GraphChat, upn: string | undefined): string[] {
  const me = upn?.toLowerCase();
  return (chat.members ?? []).filter((m) => !(me && m.email?.toLowerCase() === me)).flatMap((m) => (m.displayName ? [m.displayName] : []));
}

function chatName(chat: GraphChat, upn: string | undefined): string {
  if (chat.topic?.trim()) return chat.topic.trim();
  const names = otherNames(chat, upn);
  if (names.length === 0) return "Teams 채팅";
  return names.length > MAX_NAMES ? `${names.slice(0, MAX_NAMES).join(", ")} 외 ${names.length - MAX_NAMES}명` : names.join(", ");
}

export const noteTitle = (chat: GraphChat, upn: string | undefined, day: string) => `${chatName(chat, upn)} · ${day}`;

export const triageContext = (chat: GraphChat, upn: string | undefined) => ({ chat: chatName(chat, upn), chatType: chat.chatType ?? null, participants: otherNames(chat, upn) });

export const noteTags = (chat: GraphChat) => ["teams", ...(chat.chatType ? [`teams:${chat.chatType.toLowerCase()}`] : [])];

/** The stored note: who and when, a summary, then the (capped) transcript. */
export function buildTeamsNote(input: { chat: GraphChat; upn: string | undefined; day: string; summary: string; transcript: string }): string {
  const { chat, upn, day, summary, transcript } = input;
  const people = (chat.members ?? []).flatMap((m) => (m.displayName ? [m.displayName] : []));
  const header = [`Teams 채팅: ${chatName(chat, upn)}`, `날짜: ${day} (Asia/Seoul)`, people.length ? `참여자: ${people.join(", ")}` : "", chat.webUrl ? `원본: ${chat.webUrl}` : ""].filter(Boolean).join("\n");
  return [header, `## 요약\n${summary.trim()}`, `## 대화\n${capTranscript(transcript)}`].join("\n\n");
}
