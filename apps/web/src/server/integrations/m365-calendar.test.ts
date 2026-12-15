import { afterEach, describe, expect, it, vi } from "vitest";
import type { Integration } from "../db/schema.ts";
import type { Mirror, MirrorItem } from "./mirror.ts";
import type { SyncContext, SyncOutcome } from "./types.ts";

vi.mock("./outlook-ical-feed.ts", () => ({ hasOutlookIcalFeed: async () => false }));
vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));
vi.mock("./teams.ts", () => ({ syncChats: async (): Promise<SyncOutcome> => ({ cursor: {}, created: 0, updated: 0, removed: 0 }) }));

const { provider } = await import("./m365.ts");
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

function graph(events: unknown[]) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string> });
      return Response.json({ value: String(input).includes("/calendarView") ? events : [] });
    }),
  );
  return calls;
}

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

const context = (mirror: Mirror, cursor: Record<string, unknown> = {}): SyncContext => ({
  integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
  secret,
  config,
  cursor,
  mirror,
  now: NOW,
  patchSecret: async () => secret,
  saveCursor: async () => {},
});

const mine = { hasOutlookIcal: async () => false };

afterEach(() => vi.unstubAllGlobals());

describe("outlook calendar part", () => {
  it("mirrors an event as a meeting note and keeps its position under cursor.calendar", async () => {
    graph([event()]);
    const { mirror, upserts } = memoryMirror();
    const outcome = await provider.sync({ ...context(mirror, { calendar: { syncedAt: 1 } }), mirror });

    expect(outcome.cursor.calendar).toEqual({ syncedAt: NOW });
    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({ externalId: `outlook:E1|${START_MS}`, version: "ck1", title: "Standup", kind: "meeting", dueAt: START_MS, tags: ["calendar"], externalUrl: "https://outlook.office.com/calendar/item/E1" });
    expect(upserts[0]!.content).toContain("Room 4");
    expect(upserts[0]!.content).toContain("https://teams.microsoft.com/l/meetup-join/x");
  });

  it("asks Graph for UTC times and reads recurring occurrences through calendarView", async () => {
    const calls = graph([]);
    await syncCalendar(context(memoryMirror().mirror), mine);
    expect(calls[0]!.url).toContain("/me/calendarView?");
    expect(calls[0]!.headers.Prefer).toBe('outlook.timezone="UTC"');
  });

  it("updates the note when an event's changeKey changes", async () => {
    const id = `outlook:E1|${START_MS}`;
    const { mirror, notes, upserts } = memoryMirror({ [id]: "ck1" });
    graph([event({ changeKey: "ck2", subject: "Standup (moved to Room 5)" })]);

    expect(await syncCalendar(context(mirror), mine)).toMatchObject({ created: 0, updated: 1, removed: 0 });
    expect(notes.get(id)).toBe("ck2");
    expect(upserts[0]!.title).toBe("Standup (moved to Room 5)");
  });

  it("leaves an unchanged event alone", async () => {
    const { mirror, upserts } = memoryMirror({ [`outlook:E1|${START_MS}`]: "ck1" });
    graph([event()]);
    expect(await syncCalendar(context(mirror), mine)).toMatchObject({ created: 0, updated: 0, removed: 0 });
    expect(upserts).toEqual([]);
  });

  it("removes a cancelled upcoming event and never creates one", async () => {
    const id = `outlook:E1|${START_MS}`;
    const known = memoryMirror({ [id]: "ck1" });
    graph([event({ isCancelled: true })]);
    expect(await syncCalendar(context(known.mirror), mine)).toMatchObject({ created: 0, removed: 1 });
    expect(known.notes.has(id)).toBe(false);

    const empty = memoryMirror();
    graph([event({ isCancelled: true })]);
    expect(await syncCalendar(context(empty.mirror), mine)).toMatchObject({ created: 0, removed: 0 });
    expect(empty.upserts).toEqual([]);
  });

  it("keeps the note of a past event that has left the window", async () => {
    const past = `outlook:OLD|${NOW - 86_400_000}`;
    const { mirror, notes } = memoryMirror({ [past]: "ck" });
    graph([]);
    await syncCalendar(context(mirror), mine);
    expect(notes.has(past)).toBe(true);
  });
});

describe("outlook calendar next to an Outlook iCal row", () => {
  it("skips the sync, touches neither Graph nor notes, and says why in the cursor", async () => {
    const calls = graph([event()]);
    const { mirror, upserts } = memoryMirror();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    const first = await syncCalendar(context(mirror), { hasOutlookIcal: async () => true });
    expect(first).toEqual({ cursor: { syncedAt: NOW, skipped: "ical" }, created: 0, updated: 0, removed: 0 });
    expect(calls).toEqual([]);
    expect(upserts).toEqual([]);
    expect(log).toHaveBeenCalledTimes(1);

    await syncCalendar(context(mirror, first.cursor), { hasOutlookIcal: async () => true });
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });
});
