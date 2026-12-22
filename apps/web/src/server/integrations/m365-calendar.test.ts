import { afterEach, describe, expect, it, vi } from "vitest";
import type { Integration } from "../db/schema.ts";
import type { Mirror, MirrorItem } from "./mirror.ts";
import type { SyncContext, SyncOutcome } from "./types.ts";

const ical = vi.hoisted(() => ({ present: false }));
vi.mock("./outlook-ical-feed.ts", () => ({ hasOutlookIcalFeed: async () => ical.present }));
vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));
vi.mock("./teams.ts", () => ({ syncChats: async (): Promise<SyncOutcome> => ({ cursor: {}, created: 0, updated: 0, removed: 0 }) }));

const { provider } = await import("./m365.ts");
const { SigninRequiredError } = await import("./oauth.ts");
const { syncCalendar } = await import("./outlook-calendar.ts");

const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: Date.now() + 3_600_000, scope: "User.Read Mail.Read Chat.Read Calendars.Read" } });
const config = { tenantId: "7b5f3fb3-fa67-4870-aa34-d9dfa4e18bad", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79" };
const NOW = Date.parse("2026-12-02T00:00:00Z");
const START = "2026-12-05T01:00:00.0000000";
const START_MS = Date.parse("2026-12-05T01:00:00Z");

const event = (over: Record<string, unknown> = {}) => ({
  id: "E1",
  subject: "Standup",
  start: { dateTime: START, timeZone: "UTC" },
  end: { dateTime: "2026-12-05T01:30:00.0000000", timeZone: "UTC" },
  isAllDay: false,
  isCancelled: false,
  changeKey: "ck1",
  webLink: "https://outlook.office.com/calendar/item/E1",
  location: { displayName: "Room 4" },
  onlineMeeting: { joinUrl: "https://teams.microsoft.com/l/meetup-join/x" },
  bodyPreview: "Daily sync",
  ...over,
});

/** Graph's calendarView in pages: `pages[n]` is page n+1, linked to the next one; a `forever` list links every page to another. */
function graph(pages: unknown[][], forever = false) {
  const calls: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (!url.includes("/calendarView")) return Response.json({ value: [] });
      const n = Number(new URL(url).searchParams.get("page") ?? 1);
      const value = forever ? pages[0]!.map((e) => ({ ...(e as object), id: `E${n}` })) : (pages[n - 1] ?? []);
      const more = forever || n < pages.length;
      return Response.json({ value, ...(more ? { "@odata.nextLink": `https://graph.microsoft.com/v1.0/me/calendarView?page=${n + 1}` } : {}) });
    }),
  );
  return calls;
}

/** Graph's calendarView over a whole calendar: it answers the events that overlap the range the query asks for. */
function graphCalendar(events: ReturnType<typeof event>[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const query = new URL(String(input)).searchParams;
      const from = Date.parse(query.get("startDateTime")!);
      const to = Date.parse(query.get("endDateTime")!);
      const at = (time: { dateTime: string }) => Date.parse(`${time.dateTime}Z`);
      return Response.json({ value: events.filter((e) => at(e.end) > from && at(e.start) < to).sort((a, b) => at(a.start) - at(b.start)) });
    }),
  );
}

const on = (id: string, day: string, from = "01:00", to = "01:30") =>
  event({ id, subject: id, start: { dateTime: `${day}T${from}:00.0000000`, timeZone: "UTC" }, end: { dateTime: `${day}T${to}:00.0000000`, timeZone: "UTC" } });

/** An in-memory mirror: note state keyed by external id. */
function memoryMirror(known: Record<string, string> = {}) {
  const notes = new Map(Object.entries(known));
  const upserts: MirrorItem[] = [];
  const mirror = {
    has: async () => false,
    stalest: async () => [],
    all: async () => new Map([...notes].map(([id, version]) => [id, { noteId: id, version }])),
    upsert: async (item: MirrorItem) => {
      upserts.push(item);
      const had = notes.has(item.externalId);
      notes.set(item.externalId, item.version);
      return had ? "updated" : "created";
    },
    remove: async (id: string) => notes.delete(id),
    forSource: () => mirror,
  };
  return { mirror: mirror as unknown as Mirror, notes, upserts };
}

const context = (mirror: Mirror, cursor: Record<string, unknown> = {}, saveCursor: SyncContext["saveCursor"] = async () => {}): SyncContext => ({
  integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
  secret,
  config,
  cursor,
  mirror,
  now: NOW,
  patchSecret: async () => secret,
  saveCursor,
});

const mine = { hasOutlookIcal: async () => false };

afterEach(() => {
  vi.unstubAllGlobals();
  ical.present = false;
});

describe("outlook calendar part", () => {
  it("mirrors an event as a meeting note and keeps its position under cursor.calendar", async () => {
    graph([[event()]]);
    const { mirror, upserts } = memoryMirror();
    const outcome = await provider.sync({ ...context(mirror, { calendar: { syncedAt: 1 } }), mirror });

    expect(outcome.cursor.calendar).toEqual({ syncedAt: NOW });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ externalId: `outlook:E1|${START_MS}`, version: "ck1", title: "Standup", kind: "meeting", dueAt: START_MS, tags: ["calendar"], externalUrl: "https://outlook.office.com/calendar/item/E1" });
    expect(upserts[0]!.content).toContain("Room 4");
    expect(upserts[0]!.content).toContain("https://teams.microsoft.com/l/meetup-join/x");
  });

  it("makes one note per occurrence of a recurring event", async () => {
    const nextDay = "2026-12-06T01:00:00.0000000";
    graph([[event({ id: "SERIES" }), event({ id: "SERIES", start: { dateTime: nextDay, timeZone: "UTC" } })]]);
    const { mirror, notes } = memoryMirror();
    expect(await syncCalendar(context(mirror), mine)).toMatchObject({ created: 2 });
    expect([...notes.keys()].sort()).toEqual([`outlook:SERIES|${START_MS}`, `outlook:SERIES|${Date.parse("2026-12-06T01:00:00Z")}`]);
  });

  it("follows @odata.nextLink across pages", async () => {
    graph([[event({ id: "A" })], [event({ id: "B" })], [event({ id: "C" })]]);
    const { mirror, notes } = memoryMirror();
    expect(await syncCalendar(context(mirror), mine)).toMatchObject({ created: 3 });
    expect([...notes.keys()].sort()).toEqual(["A", "B", "C"].map((id) => `outlook:${id}|${START_MS}`));
  });

  it("keeps known upcoming notes when the page cap cuts the window short", async () => {
    const calls = graph([[event()]], true);
    const unseen = `outlook:UNSEEN|${NOW + 5 * 86_400_000}`;
    const { mirror, notes } = memoryMirror({ [unseen]: "ck" });
    const outcome = await syncCalendar(context(mirror), mine);
    expect(outcome.removed).toBe(0);
    expect(notes.has(unseen)).toBe(true);
    expect(outcome.created).toBeGreaterThan(0);
    expect(calls.length).toBeLessThan(50);
  });

  it("updates the note when an event's changeKey changes", async () => {
    const id = `outlook:E1|${START_MS}`;
    const { mirror, notes, upserts } = memoryMirror({ [id]: "ck1" });
    graph([[event({ changeKey: "ck2", subject: "Standup (moved to Room 5)" })]]);

    expect(await syncCalendar(context(mirror), mine)).toMatchObject({ created: 0, updated: 1, removed: 0 });
    expect(notes.get(id)).toBe("ck2");
    expect(upserts[0]!.title).toBe("Standup (moved to Room 5)");
  });

  it("leaves an unchanged event alone", async () => {
    const { mirror, upserts } = memoryMirror({ [`outlook:E1|${START_MS}`]: "ck1" });
    graph([[event()]]);
    expect(await syncCalendar(context(mirror), mine)).toMatchObject({ created: 0, updated: 0, removed: 0 });
    expect(upserts).toEqual([]);
  });

  it("removes a cancelled upcoming event and never creates one", async () => {
    const id = `outlook:E1|${START_MS}`;
    const known = memoryMirror({ [id]: "ck1" });
    graph([[event({ isCancelled: true })]]);
    expect(await syncCalendar(context(known.mirror), mine)).toMatchObject({ created: 0, removed: 1 });
    expect(known.notes.has(id)).toBe(false);

    const empty = memoryMirror();
    graph([[event({ isCancelled: true })]]);
    expect(await syncCalendar(context(empty.mirror), mine)).toMatchObject({ created: 0, removed: 0 });
    expect(empty.upserts).toEqual([]);
  });

  it("reaches fourteen days back for past events", async () => {
    graphCalendar([on("outside", "2026-11-17", "22:00", "22:30"), on("inside", "2026-11-18")]);
    const { mirror, upserts } = memoryMirror();
    await syncCalendar(context(mirror), mine);
    expect(upserts.map((u) => u.title)).toEqual(["inside"]);
  });

  it("writes every upcoming event before the most recent past ones when one run cannot hold them all", async () => {
    const past = Array.from({ length: 12 }, (_, i) => new Date(Date.parse("2026-11-20T00:00:00Z") + i * 86_400_000).toISOString().slice(0, 10));
    graphCalendar([...past, "2026-12-03", "2026-12-04", "2026-12-05"].map((day) => on(day, day)));
    const { mirror, upserts } = memoryMirror();
    await syncCalendar(context(mirror), mine);
    expect(upserts.map((u) => u.title)).toEqual(["2026-12-03", "2026-12-04", "2026-12-05", "2026-12-01", "2026-11-30", "2026-11-29", "2026-11-28", "2026-11-27", "2026-11-26", "2026-11-25"]);
  });

  it("keeps the note of a past event that has left the window", async () => {
    const past = `outlook:OLD|${NOW - 86_400_000}`;
    const { mirror, notes } = memoryMirror({ [past]: "ck" });
    graph([[]]);
    await syncCalendar(context(mirror), mine);
    expect(notes.has(past)).toBe(true);
  });
});

describe("outlook calendar when Graph refuses it with 403 despite the stored scope", () => {
  it("fails the run with Graph's refusal of the calendar while mail and chat cursors still advance", async () => {
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (String(input).includes("/calendarView") ? Response.json({ error: { code: "ErrorAccessDenied" } }, { status: 403 }) : Response.json({ value: [] }))));
    const store = { cursor: { calendar: { syncedAt: 1 } } as Record<string, unknown> };
    const { mirror, upserts } = memoryMirror();

    const run = provider.sync(context(mirror, store.cursor, async (cursor) => void (store.cursor = cursor)));
    await expect(run).rejects.toThrow("일정: Microsoft Graph answered 403 ErrorAccessDenied");
    await expect(run).rejects.not.toBeInstanceOf(SigninRequiredError);
    expect(store.cursor.calendar).toEqual({ syncedAt: 1 });
    expect(store.cursor.chat).toEqual({});
    expect(store.cursor.mail).toBeDefined();
    expect(upserts).toEqual([]);
  });
});

describe("outlook calendar when Graph answers calendarView with 404", () => {
  const notFoundOn = (page: string) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (!url.includes("/calendarView")) return Response.json({ value: [] });
        if ((new URL(url).searchParams.get("page") ?? "1") === page) return Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 });
        return Response.json({ value: [event()], "@odata.nextLink": "https://graph.microsoft.com/v1.0/me/calendarView?page=2" });
      }),
    );

  it("fails the part on a 404 first page instead of reporting an empty window", async () => {
    notFoundOn("1");
    const { mirror, upserts } = memoryMirror();
    const run = provider.sync(context(mirror, { calendar: { syncedAt: 1 } }));
    await expect(run).rejects.toThrow("일정: Microsoft Graph answered 404 ErrorItemNotFound");
    expect(upserts).toEqual([]);
  });

  it("fails the part on a 404 next page, and removes no known note", async () => {
    notFoundOn("2");
    const known = `outlook:GONE|${START_MS}`;
    const { mirror, notes } = memoryMirror({ [known]: "v" });
    await expect(syncCalendar(context(mirror), mine)).rejects.toThrow("Microsoft Graph answered 404");
    expect(notes.has(known)).toBe(true);
  });

  it("still reports an empty window with no error when Graph answers 200 with no events", async () => {
    graph([[]]);
    const { mirror } = memoryMirror();
    expect(await syncCalendar(context(mirror), mine)).toMatchObject({ created: 0, updated: 0, removed: 0 });
  });
});

describe("outlook calendar next to an Outlook iCal row", () => {
  it("refuses with the reason, and touches neither Graph nor notes", async () => {
    const calls = graph([[event()]]);
    const { mirror, upserts } = memoryMirror();
    await expect(syncCalendar(context(mirror), { hasOutlookIcal: async () => true })).rejects.toThrow(/iCal/);
    expect(calls).toEqual([]);
    expect(upserts).toEqual([]);
  });

  it("fails the Microsoft 365 run with that reason while chats still sync and the calendar position stays put", async () => {
    ical.present = true;
    graph([[event()]]);
    const store = { cursor: { calendar: { syncedAt: 1 } } as Record<string, unknown> };
    const { mirror, upserts } = memoryMirror();

    await expect(provider.sync(context(mirror, store.cursor, async (cursor) => void (store.cursor = cursor)))).rejects.toThrow(/iCal/);
    expect(store.cursor.calendar).toEqual({ syncedAt: 1 });
    expect(store.cursor.chat).toEqual({});
    expect(store.cursor.mail).toBeDefined();
    expect(upserts).toEqual([]);
  });
});
