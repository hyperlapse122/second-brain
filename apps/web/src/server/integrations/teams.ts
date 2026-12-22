import { sha256Hex } from "../lib/crypto.ts";
import { GraphClient, GraphError } from "./graph-client.ts";
import { m365ConfigSchema, M365Tokens } from "./m365-auth.ts";
import { parseOAuthSecret } from "./oauth.ts";
import { decisionModel, llmSummarizer } from "./mail/context.ts";
import { summarizeMail } from "./mail/summary.ts";
import type { MirrorResult } from "./mirror.ts";
import { itemProgress } from "./progress.ts";
import { buildTeamsNote, changedDaysByChange, chatUrl, dayTranscript, IncompleteChatReadError, listCandidates, listChanged, listDay, noteTags, noteTitle, readTeamsCursor, triageContext, type FindPage, type GetPage, type GraphChat, type GraphChatMessage, type TeamsCursor } from "./teams-graph.ts";
import { triageChat } from "./teams-triage.ts";
import { MAX_ITEMS_PER_RUN, type SyncContext, type SyncOutcome } from "./types.ts";

const latestTime = (a: string, b: string | undefined | null) => (b && Date.parse(b) > Date.parse(a) ? b : a);

/**
 * Graph refusing one chat for good (403 on a chat type it will not read, 400 on a filter it rejects). Such a chat is
 * skipped, or as the oldest candidate it would fail every run before any newer chat. Anything else is retried.
 */
const refusesChat = (error: unknown) => error instanceof GraphError && (error.status === 400 || error.status === 403);

/**
 * Mirrors the owner's Teams chats, one note per chat per Seoul day: the chat half of a Microsoft 365 row's sync. A
 * chat's note is rebuilt from the whole day each time something in it changes, so an edit or a deletion reaches the
 * note too. The version is a hash of the transcript, so a change that leaves the text alone (a reaction) costs no summary.
 */
export async function syncChats({ config: rawConfig, secret, cursor: rawCursor, mirror, now, patchSecret, saveCursor }: SyncContext): Promise<SyncOutcome> {
  const config = m365ConfigSchema.parse(rawConfig);
  const client = new GraphClient(new M365Tokens({ config, secret: parseOAuthSecret(secret), patch: patchSecret, now: () => Date.now() }));
  // A 404 on one chat's messages is about that chat; on the chat list it means the account cannot be reached.
  const findPage: FindPage = (url) => client.json(url);
  const listChats: GetPage = (url) => client.list(url);
  const summarize = llmSummarizer("chat");
  const progress = itemProgress(rawCursor, saveCursor);

  let cursor: TeamsCursor = readTeamsCursor(rawCursor, now);
  const walked = await listCandidates(cursor, listChats);
  const { complete } = walked;
  const candidates = [...walked.candidates];
  const cut = new Set(cursor.cut ?? []);
  // A chat cut short last run stays a candidate even when its marks have passed its newest message, and the walk may
  // end before it. A chat that is gone (404) or refused has nothing left to read.
  for (const id of cursor.cut ?? []) {
    if (candidates.some((c) => c.chat.id === id)) continue;
    try {
      const chat = await client.json<GraphChat>(chatUrl(id));
      if (chat) candidates.push({ chat, previewAt: Date.parse(chat.lastMessagePreview?.createdDateTime ?? "") || 0 });
      else cut.delete(id);
    } catch (error) {
      if (!refusesChat(error)) throw error;
      cut.delete(id);
    }
  }
  candidates.sort((a, b) => a.previewAt - b.previewAt);
  const withCut = (next: TeamsCursor): TeamsCursor => {
    const { cut: _old, ...rest } = next;
    return cut.size > 0 ? { ...rest, cut: [...cut] } : rest;
  };
  if (!complete) console.error("teams sync: more active chats than one run walks; the oldest wait for a later run");

  const tally: Record<"created" | "updated" | "removed", number> = { created: 0, updated: 0, removed: 0 };
  let days = 0;
  let handledAll = complete;
  for (const { chat, previewAt } of candidates) {
    // A chat that was started is finished, so its mark never sits halfway through its days.
    if (days >= MAX_ITEMS_PER_RUN) {
      handledAll = false;
      break;
    }
    const mark = cursor.chats[chat.id] ?? cursor.since;
    let changedMessages: GraphChatMessage[] = [];
    let cutMark: string | null = null;
    try {
      const changed = await listChanged(chat.id, mark, findPage);
      if (changed.truncated) console.error("teams sync: a chat changed more than one run reads; its oldest changes are not mirrored", chat.id);
      const changedDays = changedDaysByChange(changed.messages);
      // The cap holds inside a chat too: a chat with more changed days than the run has left is read as far as it goes.
      const todo = changedDays.slice(0, MAX_ITEMS_PER_RUN - days);
      for (const { day } of todo) {
        days++;
        const externalId = `teams:${chat.id}:${day}`;
        const result = await progress.run({ ...cursor }, externalId, async (): Promise<MirrorResult | "removed" | null> => {
          const messages = await listDay(chat.id, day, findPage);
          // An empty answer (a 404, a lagging replica) says nothing about the day, so it must not remove the note.
          if (messages.length === 0) return null;
          const transcript = dayTranscript(messages);
          // Every readable message of the day was deleted: the deleted words must not stay in the brain.
          if (!transcript) return (await mirror.remove(externalId)) ? "removed" : null;
          const version = await sha256Hex(transcript.text);
          const prior = await mirror.version(externalId);
          if (prior === version) return "unchanged";
          const tags = noteTags(chat);
          const firstSave = prior === null;
          if (firstSave) {
            const decision = await triageChat({ ...triageContext(chat, config.upn), day, humanMessages: transcript.humanMessages, transcript: transcript.text }, config.chat, decisionModel());
            if (!decision.keep) return null;
            if (decision.category) tags.push(`chat:${decision.category}`);
          }
          const title = noteTitle(chat, config.upn, day);
          const summary = await summarizeMail({ subject: title, body: transcript.text, original: transcript.text }, summarize);
          return mirror.upsert({
            externalId,
            version,
            title,
            content: buildTeamsNote({ chat, upn: config.upn, day, summary, transcript: transcript.text }),
            original: transcript.text,
            externalUrl: chat.webUrl ?? null,
            locator: { chatId: chat.id },
            tags,
            createdAt: transcript.firstAt <= now ? transcript.firstAt : undefined,
          });
        });
        if (result === "created" || result === "updated" || result === "removed") tally[result]++;
      }
      // Only a chat read to the end moves past its changes; a refusal halfway leaves the rest for the preview mark.
      if (todo.length < changedDays.length) {
        // The mark stops at the last day read, so the days left are listed again next run, and the run's `since` stays put.
        // Graph's `gt` filter would drop an unread day whose change time equals the last read one, so only then does
        // the mark step back a millisecond; stepping back always would re-read the last day and cost a slot every run.
        const last = todo[todo.length - 1]!.changedAt;
        const tied = Date.parse(changedDays[todo.length]!.changedAt) === Date.parse(last);
        cutMark = tied ? new Date(Date.parse(last) - 1).toISOString() : last;
        cut.add(chat.id);
        handledAll = false;
      } else if (changedDays.length > 0) {
        // Every changed day was read. An empty answer (a lagging replica) proves nothing, so it leaves a cut chat cut, mark and all.
        cut.delete(chat.id);
      } else if (cut.has(chat.id)) {
        cutMark = mark;
      }
      changedMessages = changed.messages;
    } catch (error) {
      if (error instanceof IncompleteChatReadError) {
        // Its mark and the run's `since` stay put, so the next run reads the chat again from the same place.
        console.error("teams sync: a chat was read only in part; a later run reads it again", chat.id, error.message);
        handledAll = false;
        continue;
      }
      if (!refusesChat(error)) throw error;
      cut.delete(chat.id);
      console.error("teams sync: Graph refuses to read a chat; skipping it", chat.id, error instanceof Error ? error.message : error);
    }
    // The preview time is in the mark too, so a chat whose changes read back empty still leaves the candidates.
    const next = cutMark ? latestTime(mark, cutMark) : changedMessages.reduce((m, msg) => latestTime(m, msg.lastModifiedDateTime), latestTime(mark, new Date(previewAt).toISOString()));
    cursor = withCut({ ...cursor, chats: { ...cursor.chats, [chat.id]: next } });
  }

  if (handledAll && candidates.length > 0) {
    const since = new Date(Math.max(...candidates.map((c) => c.previewAt))).toISOString();
    cursor = withCut({ since, chats: Object.fromEntries(Object.entries(cursor.chats).filter(([id, mark]) => cut.has(id) || Date.parse(mark) > Date.parse(since))) });
  }
  return { cursor: { ...withCut(cursor) }, ...tally };
}
