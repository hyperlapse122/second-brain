import { afterEach, describe, expect, it, vi } from "vitest";
import type { Integration } from "../db/schema.ts";
import type { MirrorItem } from "./mirror.ts";
import type { GraphChat, GraphChatMessage } from "./teams-graph.ts";
import type { SyncContext } from "./types.ts";

const summaries = vi.hoisted(() => ({ count: 0 }));
const decider = vi.hoisted(() => ({ run: undefined as undefined | ((model: string, inputs: Record<string, unknown>) => Promise<unknown>) }));
vi.mock("./mail/context.ts", () => ({
  llmSummarizer: () => async () => (summaries.count++, "- 요약"),
  decisionModel: () => (decider.run ? { run: decider.run } : undefined),
}));

const { syncChats } = await import("./teams.ts");

const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: Date.now() + 3_600_000, scope: "User.Read Mail.Read Chat.Read" } });
const config = { tenantId: "7b5f3fb3-fa67-4870-aa34-d9dfa4e18bad", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79", upn: "me@x.com" };
const NOW = Date.parse("2026-12-10T00:00:00Z");

const m = (id: string, created: string, text: string, modified = created): GraphChatMessage => ({
  id,
  messageType: "message",
  createdDateTime: created,
  lastModifiedDateTime: modified,
  from: { user: { displayName: "Ann" } },
  body: { contentType: "text", content: text },
});

/** A tenant with chats and messages; answers the three kinds of Graph request the sync makes. */
function graph(chats: GraphChat[], messages: Record<string, GraphChatMessage[]>, refused: string[] = [], emptyDays = false) {
  const urls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = decodeURIComponent(String(input));
      urls.push(url);
      const one = /\/me\/chats\/([^/?]+)/.exec(url)?.[1];
      if (one) return Response.json(chats.find((c) => c.id === one) ?? {}, { status: chats.some((c) => c.id === one) ? 200 : 404 });
      if (url.includes("/me/chats")) return Response.json({ value: [...chats].sort((a, b) => b.lastMessagePreview!.createdDateTime!.localeCompare(a.lastMessagePreview!.createdDateTime!)) });
      const id = /\/chats\/([^/]+)\/messages/.exec(url)![1]!;
      if (refused.includes(id)) return Response.json({ error: { code: "Forbidden" } }, { status: 403 });
      const all = messages[id] ?? [];
      const gt = /lastModifiedDateTime gt (\S+)/.exec(url)?.[1];
      const lt = /createdDateTime lt (\S+)/.exec(url)?.[1];
      if (lt && emptyDays) return Response.json({}, { status: 404 });
      const picked = gt ? all.filter((x) => x.lastModifiedDateTime! > gt) : lt ? all.filter((x) => x.createdDateTime < lt) : all;
      return Response.json({ value: picked });
    }),
  );
  return urls;
}

/** A mirror that keeps items by external id and answers like the real one. */
function memoryMirror() {
  const items = new Map<string, MirrorItem>();
  return {
    items,
    upsert: async (item: MirrorItem) => {
      const had = items.get(item.externalId);
      if (had?.version === item.version) return "unchanged" as const;
      items.set(item.externalId, item);
      return had ? ("updated" as const) : ("created" as const);
    },
    version: async (externalId: string) => items.get(externalId)?.version ?? null,
    remove: async (externalId: string) => items.delete(externalId),
  };
}

async function run(store: { cursor: Record<string, unknown> }, mirror: ReturnType<typeof memoryMirror>, extra: Record<string, unknown> = {}) {
  const ctx: SyncContext = {
    integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
    secret,
    config: { ...config, ...extra },
    cursor: store.cursor,
    mirror: mirror as never,
    now: NOW,
    patchSecret: async () => secret,
    saveCursor: async (cursor) => void (store.cursor = cursor),
  };
  const outcome = await syncChats(ctx);
  store.cursor = outcome.cursor;
  return outcome;
}

afterEach(() => {
  vi.unstubAllGlobals();
  decider.run = undefined;
});

const chatA: GraphChat = { id: "A", chatType: "oneOnOne", webUrl: "https://teams/A", members: [{ displayName: "Me", email: "me@x.com" }, { displayName: "Ann", email: "ann@x.com" }], lastMessagePreview: { createdDateTime: "2026-12-09T02:00:00Z" } };
const dataA = [m("1", "2026-12-08T01:00:00Z", "어제 이야기"), m("2", "2026-12-09T01:00:00Z", "오늘 아침"), m("3", "2026-12-09T02:00:00Z", "오늘 점심")];

describe("teams sync", () => {
  it("writes one note per chat per Seoul day, and a second run with the same Graph data writes nothing", async () => {
    graph([chatA], { A: dataA });
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();

    expect(await run(store, mirror)).toMatchObject({ created: 2, updated: 0, removed: 0 });
    expect([...mirror.items.keys()].sort()).toEqual(["teams:A:2026-12-08", "teams:A:2026-12-09"]);
    const today = mirror.items.get("teams:A:2026-12-09")!;
    expect(today).toMatchObject({ title: "Ann · 2026-12-09", externalUrl: "https://teams/A", locator: { chatId: "A" }, tags: ["teams", "teams:oneonone"] });
    expect(today.content).toContain("## 요약\n- 요약");
    expect(today.original).toBe("10:00 Ann: 오늘 아침\n11:00 Ann: 오늘 점심");
    expect(store.cursor.since).toBe("2026-12-09T02:00:00.000Z");

    expect(await run(store, mirror)).toMatchObject({ created: 0, updated: 0 });
    expect(mirror.items.size).toBe(2);
  });

  it("rebuilds only the day of an edited message", async () => {
    const data = { A: [...dataA] };
    graph([chatA], data);
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();
    await run(store, mirror);

    data.A[0] = m("1", "2026-12-08T01:00:00Z", "고친 말", "2026-12-09T05:00:00Z");
    graph([{ ...chatA, lastMessagePreview: { createdDateTime: "2026-12-09T05:00:00Z" } }], data);
    expect(await run(store, mirror)).toMatchObject({ created: 0, updated: 1 });
    expect(mirror.items.get("teams:A:2026-12-08")!.original).toContain("고친 말");
  });

  it("starts no new chat once the day budget is spent, keeps the unfinished chat for the next run, and then catches up", async () => {
    const chats: GraphChat[] = [];
    const data: Record<string, GraphChatMessage[]> = {};
    for (let i = 0; i < 12; i++) {
      const at = `2026-12-09T${String(i).padStart(2, "0")}:30:00Z`;
      chats.push({ id: `c${i}`, chatType: "group", lastMessagePreview: { createdDateTime: at } });
      data[`c${i}`] = [m(`m${i}`, at, `chat ${i}`)];
    }
    graph(chats, data);
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();

    expect((await run(store, mirror)).created).toBe(10);
    expect(store.cursor.since).toBe("2026-12-07T00:00:00.000Z");
    expect((await run(store, mirror)).created).toBe(2);
    expect(mirror.items.size).toBe(12);
    expect(store.cursor).toEqual({ since: "2026-12-09T11:30:00.000Z", chats: {} });
  });

  it("removes a day's note once every message of that day is deleted", async () => {
    const data = { A: [...dataA] };
    graph([chatA], data);
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();
    await run(store, mirror);

    data.A[0] = { ...m("1", "2026-12-08T01:00:00Z", "", "2026-12-09T05:00:00Z"), deletedDateTime: "2026-12-09T05:00:00Z" };
    graph([{ ...chatA, lastMessagePreview: { createdDateTime: "2026-12-09T05:00:00Z" } }], data);
    expect(await run(store, mirror)).toMatchObject({ removed: 1 });
    expect([...mirror.items.keys()]).toEqual(["teams:A:2026-12-09"]);
  });

  it("skips a chat Graph refuses to read and still mirrors the newer ones", async () => {
    const chatB: GraphChat = { id: "B", chatType: "group", lastMessagePreview: { createdDateTime: "2026-12-09T03:00:00Z" } };
    graph([chatA, chatB], { A: dataA, B: [m("b1", "2026-12-09T03:00:00Z", "B 대화")] }, ["A"]);
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();
    expect(await run(store, mirror)).toMatchObject({ created: 1 });
    expect([...mirror.items.keys()]).toEqual(["teams:B:2026-12-09"]);
    expect(store.cursor.since).toBe("2026-12-09T03:00:00.000Z");
  });

  it("fails the run when the chat list answers 404, instead of reporting no chats", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "NotFound" } }, { status: 404 })));
    await expect(run({ cursor: {} }, memoryMirror())).rejects.toThrow("Microsoft Graph answered 404 NotFound");
  });

  it("writes no summary when a change leaves the day's text alone, such as a reaction", async () => {
    const data = { A: [...dataA] };
    graph([chatA], data);
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();
    await run(store, mirror);
    const before = summaries.count;

    data.A[2] = m("3", "2026-12-09T02:00:00Z", "오늘 점심", "2026-12-09T06:00:00Z");
    graph([{ ...chatA, lastMessagePreview: { createdDateTime: "2026-12-09T06:00:00Z" } }], data);
    expect(await run(store, mirror)).toMatchObject({ created: 0, updated: 0 });
    expect(summaries.count).toBe(before);
  });

  it("keeps a day's note when Graph answers the day with nothing at all", async () => {
    const data = { A: [...dataA] };
    graph([chatA], data);
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();
    await run(store, mirror);

    data.A[0] = m("1", "2026-12-08T01:00:00Z", "고친 말", "2026-12-09T05:00:00Z");
    graph([{ ...chatA, lastMessagePreview: { createdDateTime: "2026-12-09T05:00:00Z" } }], data, [], true);
    expect(await run(store, mirror)).toMatchObject({ removed: 0 });
    expect(mirror.items.has("teams:A:2026-12-08")).toBe(true);
  });

  describe("chat policy", () => {
    const modelChat = { chat: { triage: { mode: "model", threshold: 0.5 } } };
    const answer = (keep: number, choice = "decision_or_update") => ({ answers: { keep: { noul: keep }, category: { choice } } });

    it("drops a day the model rejects: no note, no summary", async () => {
      graph([chatA], { A: dataA });
      decider.run = async () => answer(0.1, "small_talk");
      const before = summaries.count;
      const mirror = memoryMirror();
      expect(await run({ cursor: {} }, mirror, modelChat)).toMatchObject({ created: 0, updated: 0 });
      expect(mirror.items.size).toBe(0);
      expect(summaries.count).toBe(before);
    });

    it("tags a kept day with its category", async () => {
      graph([chatA], { A: dataA });
      decider.run = async () => answer(0.9);
      const mirror = memoryMirror();
      expect(await run({ cursor: {} }, mirror, modelChat)).toMatchObject({ created: 2 });
      expect(mirror.items.get("teams:A:2026-12-09")!.tags).toEqual(["teams", "teams:oneonone", "chat:decision_or_update"]);
    });

    it("does not ask the model again when a kept day is edited", async () => {
      const data = { A: [...dataA] };
      graph([chatA], data);
      const ask = vi.fn(async () => answer(0.9));
      decider.run = ask;
      const store = { cursor: {} as Record<string, unknown> };
      const mirror = memoryMirror();
      await run(store, mirror, modelChat);
      ask.mockClear();

      data.A[0] = m("1", "2026-12-08T01:00:00Z", "고친 말", "2026-12-09T05:00:00Z");
      graph([{ ...chatA, lastMessagePreview: { createdDateTime: "2026-12-09T05:00:00Z" } }], data);
      expect(await run(store, mirror, modelChat)).toMatchObject({ updated: 1 });
      expect(ask).not.toHaveBeenCalled();
    });

    it("asks the model when a row has no chat policy: a small-talk answer drops the day and skips the summary", async () => {
      graph([chatA], { A: dataA });
      decider.run = async () => answer(0.1, "small_talk");
      const before = summaries.count;
      const mirror = memoryMirror();
      expect(await run({ cursor: {} }, mirror)).toMatchObject({ created: 0, updated: 0 });
      expect(mirror.items.size).toBe(0);
      expect(summaries.count).toBe(before);
    });

    it("keeps a day a person wrote when a row with no chat policy has no model binding", async () => {
      graph([chatA], { A: dataA });
      const mirror = memoryMirror();
      expect(await run({ cursor: {} }, mirror)).toMatchObject({ created: 2 });
      expect(mirror.items.get("teams:A:2026-12-09")!.tags).toEqual(["teams", "teams:oneonone"]);
    });

    it("drops a day only bots wrote when a row with no chat policy has no model binding", async () => {
      const bot = (id: string, created: string): GraphChatMessage => ({ ...m(id, created, "빌드 실패"), from: { application: { displayName: "CI" } } });
      graph([chatA], { A: [bot("1", "2026-12-08T01:00:00Z")] });
      const mirror = memoryMirror();
      expect(await run({ cursor: {} }, mirror)).toMatchObject({ created: 0 });
      expect(mirror.items.size).toBe(0);
    });

    it("falls back to the heuristic when the model throws, keeping a day a person wrote", async () => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      graph([chatA], { A: dataA });
      decider.run = async () => {
        throw new Error("503");
      };
      const mirror = memoryMirror();
      expect(await run({ cursor: {} }, mirror)).toMatchObject({ created: 2 });
    });

    it("keeps every day with today's tags, and never asks the model, in all mode", async () => {
      graph([chatA], { A: dataA });
      const ask = vi.fn();
      decider.run = ask;
      const mirror = memoryMirror();
      expect(await run({ cursor: {} }, mirror, { chat: { triage: { mode: "all" } } })).toMatchObject({ created: 2 });
      expect(mirror.items.get("teams:A:2026-12-09")!.tags).toEqual(["teams", "teams:oneonone"]);
      expect(ask).not.toHaveBeenCalled();
    });
  });
});

describe("teams sync of one chat with more changed days than a run may read", () => {
  it("reads the oldest days first, leaves the rest ahead of the chat's mark, and finishes them next run", async () => {
    const dayAt = (i: number) => new Date(Date.UTC(2026, 11, 8 + i, 3)).toISOString();
    const data = Array.from({ length: 15 }, (_, i) => m(`m${i}`, dayAt(i), `day ${i}`));
    graph([{ ...chatA, lastMessagePreview: { createdDateTime: dayAt(14) } }], { A: data });
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();

    expect((await run(store, mirror)).created).toBe(10);
    expect([...mirror.items.keys()].sort()).toEqual(data.slice(0, 10).map((x) => `teams:A:${x.createdDateTime.slice(0, 10)}`));
    // The run's `since` did not jump past the five days left.
    expect(store.cursor.since).toBe("2026-12-07T00:00:00.000Z");

    expect((await run(store, mirror)).created).toBe(5);
    expect(mirror.items.size).toBe(15);
    expect(store.cursor).toEqual({ since: dayAt(14), chats: {} });
  });

  it("does not lose the days left when edits made after the newest message put the chat's mark past its preview time", async () => {
    const dayAt = (i: number) => new Date(Date.UTC(2026, 11, 8 + i, 3)).toISOString();
    const preview = dayAt(14);
    // Every day was edited or reacted to after the newest message was written, one minute apart.
    const editedAt = (i: number) => new Date(Date.parse(preview) + 3_600_000 + i * 60_000).toISOString();
    const data = Array.from({ length: 15 }, (_, i) => m(`m${i}`, dayAt(i), `day ${i}`, editedAt(i)));
    graph([{ ...chatA, lastMessagePreview: { createdDateTime: preview } }], { A: data });
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();

    expect((await run(store, mirror)).created).toBe(10);
    // The mark is past the preview time, which would end the chat's candidacy; the cursor says it is unfinished.
    expect(Date.parse((store.cursor.chats as Record<string, string>).A!)).toBeGreaterThan(Date.parse(preview));
    expect(store.cursor.cut).toEqual(["A"]);
    expect(store.cursor.since).toBe("2026-12-07T00:00:00.000Z");

    expect((await run(store, mirror)).created).toBe(5);
    expect(mirror.items.size).toBe(15);
    expect(store.cursor.cut).toBeUndefined();
  });

  it("drops a cut chat that Graph no longer has, after asking for it, and keeps nothing of its cut state", async () => {
    const urls = graph([], {});
    const store = { cursor: { since: "2026-12-07T00:00:00.000Z", chats: { A: "2026-12-20T00:00:00.000Z" }, cut: ["A"] } as Record<string, unknown> };

    await run(store, memoryMirror());

    expect(urls.some((u) => /\/me\/chats\/A\?/.test(u))).toBe(true);
    expect(store.cursor).toEqual({ since: "2026-12-07T00:00:00.000Z", chats: { A: "2026-12-20T00:00:00.000Z" } });
  });

  it("keeps a cut chat cut when its changes read back empty, so a lagging replica cannot lose the days left", async () => {
    graph([chatA], { A: [] });
    const store = { cursor: { since: "2026-12-07T00:00:00.000Z", chats: { A: "2026-12-01T00:00:00.000Z" }, cut: ["A"] } as Record<string, unknown> };

    await run(store, memoryMirror());

    expect(store.cursor.cut).toEqual(["A"]);
    // `since` moved past the mark, but a cut chat's mark is where its unread changes start, so it stays.
    expect(store.cursor.chats).toEqual({ A: "2026-12-01T00:00:00.000Z" });
  });

  /** Chat X takes nine of the run's ten days, so chat A, the newer one, gets one slot. */
  function oneSlotWorld(modified: (day: number) => string | undefined) {
    const dayAt = (day: number) => new Date(Date.UTC(2026, 11, day, 3)).toISOString();
    const x: GraphChat = { id: "X", chatType: "group", lastMessagePreview: { createdDateTime: dayAt(16) } };
    const a: GraphChat = { id: "A", chatType: "group", lastMessagePreview: { createdDateTime: dayAt(19) } };
    const data = {
      X: Array.from({ length: 9 }, (_, i) => m(`x${i}`, dayAt(8 + i), `x ${i}`)),
      A: [17, 18, 19].map((day) => m(`a${day}`, dayAt(day), `a ${day}`, modified(day) ?? dayAt(day))),
    };
    graph([x, a], data);
    const mirror = memoryMirror();
    const versionReads: string[] = [];
    const version = mirror.version;
    mirror.version = async (id: string) => (versionReads.push(id), version(id));
    return { mirror, versionReads, dayAt, store: { cursor: {} as Record<string, unknown> } };
  }

  it("moves a cut chat forward when it gets one slot: its mark stays at the last day read, which is not read again", async () => {
    const { mirror, versionReads, dayAt, store } = oneSlotWorld(() => undefined);

    expect((await run(store, mirror)).created).toBe(10);
    expect((store.cursor.chats as Record<string, string>).A).toBe(dayAt(17));
    expect(store.cursor.cut).toEqual(["A"]);

    versionReads.length = 0;
    expect((await run(store, mirror)).created).toBe(2);
    expect(versionReads).toEqual(["teams:A:2026-12-18", "teams:A:2026-12-19"]);
    expect(store.cursor.cut).toBeUndefined();
  });

  it("steps the mark back a millisecond only when the next unread day changed at the same moment", async () => {
    const { mirror, dayAt, store } = oneSlotWorld(() => "2026-12-25T00:00:00.000Z");

    expect((await run(store, mirror)).created).toBe(10);
    expect((store.cursor.chats as Record<string, string>).A).toBe("2026-12-24T23:59:59.999Z");
    expect(dayAt(17)).toBeTruthy();

    expect((await run(store, mirror)).created).toBe(2);
    expect(mirror.items.size).toBe(12);
    expect(store.cursor.cut).toBeUndefined();
  });
});

describe("teams sync when Graph answers 404 partway through a chat", () => {
  /** Cuts one kind of chat A's message reads into two pages, and answers the second page with a 404. */
  function loseSecondPage(read: "changed" | "day") {
    const whole = globalThis.fetch;
    const cuts = read === "changed" ? "lastModifiedDateTime gt" : "createdDateTime lt";
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const url = decodeURIComponent(input);
        if (url.endsWith("&page=2")) return Response.json({ error: { code: "NotFound" } }, { status: 404 });
        const response = await whole(input);
        if (!url.includes("/chats/A/messages") || !url.includes(cuts)) return response;
        const { value } = (await response.json()) as { value: GraphChatMessage[] };
        const newest = value.toSorted((a, b) => b.createdDateTime.localeCompare(a.createdDateTime)).slice(0, 1);
        return Response.json({ value: newest, "@odata.nextLink": `${input}&page=2` });
      }),
    );
  }

  const chatB: GraphChat = { id: "B", chatType: "group", lastMessagePreview: { createdDateTime: "2026-12-09T03:00:00Z" } };
  const data = { A: dataA, B: [m("b1", "2026-12-09T03:00:00Z", "B 대화")] };

  it("leaves the chat's changes for the next run, and still mirrors the other chats", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    graph([chatA, chatB], data);
    loseSecondPage("changed");
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();

    expect(await run(store, mirror)).toMatchObject({ created: 1 });
    expect([...mirror.items.keys()]).toEqual(["teams:B:2026-12-09"]);
    expect(store.cursor).toEqual({ since: "2026-12-07T00:00:00.000Z", chats: { B: "2026-12-09T03:00:00.000Z" } });
    expect(error).toHaveBeenCalled();

    graph([chatA, chatB], data);
    expect(await run(store, mirror)).toMatchObject({ created: 2 });
    expect([...mirror.items.keys()].sort()).toEqual(["teams:A:2026-12-08", "teams:A:2026-12-09", "teams:B:2026-12-09"]);
  });

  it("does not rebuild a note from half a day, and rebuilds it from the whole day next run", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    graph([chatA], data);
    const store = { cursor: {} as Record<string, unknown> };
    const mirror = memoryMirror();
    await run(store, mirror);
    const before = store.cursor;

    const edited = { ...data, A: [dataA[0]!, m("2", "2026-12-09T01:00:00Z", "고친 아침", "2026-12-09T04:00:00Z"), dataA[2]!] };
    const chats = [{ ...chatA, lastMessagePreview: { createdDateTime: "2026-12-09T04:00:00Z" } }];
    graph(chats, edited);
    loseSecondPage("day");
    expect(await run(store, mirror)).toMatchObject({ updated: 0 });
    expect(mirror.items.get("teams:A:2026-12-09")!.original).toBe("10:00 Ann: 오늘 아침\n11:00 Ann: 오늘 점심");
    expect(store.cursor).toEqual(before);

    graph(chats, edited);
    expect(await run(store, mirror)).toMatchObject({ updated: 1 });
    expect(mirror.items.get("teams:A:2026-12-09")!.original).toBe("10:00 Ann: 고친 아침\n11:00 Ann: 오늘 점심");
  });

  it("keeps a cut chat cut, with its mark", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    graph([chatA], data);
    loseSecondPage("changed");
    const cursor = { since: "2026-12-07T00:00:00.000Z", chats: { A: "2026-12-07T12:00:00.000Z" }, cut: ["A"] };
    const store = { cursor: { ...cursor } as Record<string, unknown> };

    await run(store, memoryMirror());
    expect(store.cursor).toEqual(cursor);
  });

  it("takes a 404 on the first page as a chat that is gone, and moves on", async () => {
    graph([chatA], data);
    const whole = globalThis.fetch;
    vi.stubGlobal("fetch", vi.fn(async (input: string) => (input.includes("/messages?") ? Response.json({}, { status: 404 }) : whole(input))));
    const store = { cursor: {} as Record<string, unknown> };

    expect(await run(store, memoryMirror())).toMatchObject({ created: 0, removed: 0 });
    expect(store.cursor).toEqual({ since: "2026-12-09T02:00:00.000Z", chats: {} });
  });
});
