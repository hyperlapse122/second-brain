import { describe, expect, it } from "vitest";
import { buildTeamsNote, capTranscript, changedDays, dayTranscript, listCandidates, listDay, noteTags, noteTitle, readTeamsCursor, type GetPage, type GraphChat, type GraphChatMessage, type Page } from "./teams-graph.ts";

const msg = (id: string, created: string, text: string, extra: Partial<GraphChatMessage> = {}): GraphChatMessage => ({
  id,
  messageType: "message",
  createdDateTime: created,
  lastModifiedDateTime: created,
  from: { user: { displayName: "Ann" } },
  body: { contentType: "text", content: text },
  ...extra,
});
const chat = (id: string, preview: string, extra: Partial<GraphChat> = {}): GraphChat => ({ id, chatType: "group", lastMessagePreview: { createdDateTime: preview }, ...extra });

/** Pages served in order, whatever the URL. */
const pages = (...list: Array<Page<unknown>>): GetPage => {
  let i = 0;
  return async () => (list[i++] ?? {}) as never;
};

describe("teams cursor", () => {
  it("starts three days back and drops marks it cannot read", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    expect(readTeamsCursor({}, now)).toEqual({ since: "2026-12-07T00:00:00.000Z", chats: {} });
    expect(readTeamsCursor({ since: "2026-12-09T00:00:00Z", chats: { a: "2026-12-09T01:00:00Z", b: 5 } }, now)).toEqual({ since: "2026-12-09T00:00:00Z", chats: { a: "2026-12-09T01:00:00Z" } });
  });
});

describe("listCandidates", () => {
  const cursor = { since: "2026-12-05T00:00:00Z", chats: { done: "2026-12-06T00:00:00Z" } };

  it("takes chats newer than their mark, oldest first, and stops at the first chat that is not newer than since", async () => {
    const { candidates, complete } = await listCandidates(
      cursor,
      pages({ value: [chat("c3", "2026-12-08T00:00:00Z"), chat("done", "2026-12-06T00:00:00Z"), chat("c1", "2026-12-06T12:00:00Z")], "@odata.nextLink": "next" }, { value: [chat("old", "2026-12-04T00:00:00Z"), chat("never", "2026-12-09T00:00:00Z")] }),
    );
    expect(candidates.map((c) => c.chat.id)).toEqual(["c1", "c3"]);
    expect(complete).toBe(true);
  });

  it("walks past a chat that has no message yet", async () => {
    const { candidates } = await listCandidates(cursor, pages({ value: [{ id: "empty", chatType: "group", lastMessagePreview: null }, chat("c3", "2026-12-08T00:00:00Z")] }));
    expect(candidates.map((c) => c.chat.id)).toEqual(["c3"]);
  });

  it("says so when the page cap cut the walk short", async () => {
    const endless: GetPage = async () => ({ value: [chat("x", "2026-12-08T00:00:00Z")], "@odata.nextLink": "again" }) as never;
    expect((await listCandidates(cursor, endless)).complete).toBe(false);
  });
});

describe("days", () => {
  it("names the Seoul day of each changed message, so a message after 15:00 UTC lands on the next day", () => {
    expect(changedDays([msg("a", "2026-12-01T14:59:00Z", "x"), msg("b", "2026-12-01T15:00:00Z", "y"), msg("c", "2026-12-01T16:00:00Z", "z")])).toEqual(["2026-12-01", "2026-12-02"]);
  });

  it("reads a day back through the pages until one reaches before it, and keeps only that day", async () => {
    const day = await listDay(
      "c",
      "2026-12-02",
      pages({ value: [msg("n", "2026-12-02T10:00:00Z", "new"), msg("m", "2026-12-02T01:00:00Z", "mid")], "@odata.nextLink": "p2" }, { value: [msg("e", "2026-12-01T14:00:00Z", "edge"), msg("o", "2026-12-01T13:00:00Z", "old")], "@odata.nextLink": "p3" }, { value: [msg("never", "2026-11-30T00:00:00Z", "no")] }),
    );
    expect(day.map((m) => m.id)).toEqual(["n", "m"]);
  });
});

describe("dayTranscript", () => {
  it("writes one Seoul-time line per message, oldest first, with html as text and file names", () => {
    const t = dayTranscript([
      msg("2", "2026-12-02T01:30:00Z", "<p>두 번째 &amp; 끝</p>", { body: { contentType: "html", content: "<p>두 번째 &amp; 끝</p>" }, from: { application: { displayName: "Bot" } } }),
      msg("1", "2026-12-02T00:05:00Z", "첫 줄", { attachments: [{ name: "a.pdf" }] }),
      msg("3", "2026-12-02T02:00:00Z", "", { from: null }),
    ]);
    expect(t?.text).toBe("09:05 Ann: 첫 줄 [첨부: a.pdf]\n10:30 Bot: 두 번째 & 끝");
  });

  it("keeps the link of a shared file, and no link for any other attachment", () => {
    const url = "https://contoso.sharepoint.com/:w:/s/team/Eabc";
    const t = dayTranscript([
      msg("1", "2026-12-02T00:00:00Z", "계획서", { attachments: [{ name: "plan.docx", contentType: "reference", contentUrl: url }] }),
      msg("2", "2026-12-02T00:01:00Z", "카드", { attachments: [{ name: "card", contentType: "application/vnd.microsoft.card.codesnippet", contentUrl: "https://example.com/x" }] }),
      msg("3", "2026-12-02T00:02:00Z", "링크", { attachments: [{ name: "odd", contentType: "reference", contentUrl: "file:///etc/passwd" }] }),
    ]);
    expect(t?.text).toBe(`09:00 Ann: 계획서 [첨부: plan.docx (${url})]\n09:01 Ann: 카드 [첨부: card]\n09:02 Ann: 링크 [첨부: odd]`);
  });

  it("encodes a space in a shared file's link, so the link stays whole", () => {
    const raw = "https://contoso-my.sharepoint.com/personal/ann/Documents/Microsoft Teams Chat Files/plan 2027.docx";
    const t = dayTranscript([msg("1", "2026-12-02T00:00:00Z", "파일", { attachments: [{ name: "plan 2027.docx", contentType: "reference", contentUrl: raw }] })]);
    expect(t?.text).toBe(`09:00 Ann: 파일 [첨부: plan 2027.docx (${raw.replaceAll(" ", "%20")})]`);
  });

  it("counts the messages a person wrote, not those of a bot or app", () => {
    const bot = { from: { application: { displayName: "Bot" } } };
    expect(dayTranscript([msg("1", "2026-12-02T00:00:00Z", "a", bot), msg("2", "2026-12-02T00:01:00Z", "b", bot)])?.humanMessages).toBe(0);
    expect(dayTranscript([msg("1", "2026-12-02T00:00:00Z", "a", bot), msg("2", "2026-12-02T00:01:00Z", "b")])?.humanMessages).toBe(1);
  });

  it("skips system events and deleted messages, and is null when nothing is left", () => {
    expect(dayTranscript([msg("s", "2026-12-02T00:00:00Z", "joined", { messageType: "systemEventMessage" }), msg("d", "2026-12-02T00:01:00Z", "gone", { deletedDateTime: "2026-12-02T01:00:00Z" })])).toBeNull();
  });
});

describe("capTranscript", () => {
  it("cuts at a line end and says how many lines were left out", () => {
    const text = ["aaaa", "bbbb", "cccc", "dddd"].join("\n");
    expect(capTranscript(text, 10)).toBe("aaaa\nbbbb\n… (이후 2줄 생략)");
    expect(capTranscript(text, 100)).toBe(text);
  });
});

describe("note text", () => {
  const group = chat("c", "2026-12-02T00:00:00Z", { members: [{ displayName: "Me", email: "Me@x.com" }, { displayName: "Ann", email: "ann@x.com" }, { displayName: "Bob", email: "bob@x.com" }], webUrl: "https://teams/c" });

  it("titles a topicless chat by the other members and the day, and a topical one by its topic", () => {
    expect(noteTitle(group, "me@x.com", "2026-12-02")).toBe("Ann, Bob · 2026-12-02");
    expect(noteTitle({ ...group, topic: "프로젝트" }, "me@x.com", "2026-12-02")).toBe("프로젝트 · 2026-12-02");
    expect(noteTitle({ id: "z" }, undefined, "2026-12-02")).toBe("Teams 채팅 · 2026-12-02");
  });

  it("tags by chat type", () => {
    expect(noteTags({ ...group, chatType: "meeting" })).toEqual(["teams", "teams:meeting"]);
  });

  it("puts the header, the summary, and the transcript in one note", () => {
    const note = buildTeamsNote({ chat: group, upn: "me@x.com", day: "2026-12-02", summary: "- 요약", transcript: "09:00 Ann: 안녕" });
    expect(note).toBe("Teams 채팅: Ann, Bob\n날짜: 2026-12-02 (Asia/Seoul)\n참여자: Me, Ann, Bob\n원본: https://teams/c\n\n## 요약\n- 요약\n\n## 대화\n09:00 Ann: 안녕");
  });
});
