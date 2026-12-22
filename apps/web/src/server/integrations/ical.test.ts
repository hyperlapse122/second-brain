import { afterEach, describe, expect, it, vi } from "vitest";
import type { Integration } from "../db/schema.ts";
import { provider } from "./ical.ts";
import type { Mirror, MirrorItem } from "./mirror.ts";

afterEach(() => vi.unstubAllGlobals());

describe("iCal feed sync", () => {
  it("reaches two days back for past events", async () => {
    const vevent = (uid: string, start: string) => ["BEGIN:VEVENT", `UID:${uid}`, `DTSTART:${start}`, `SUMMARY:${uid}`, "END:VEVENT"];
    const feed = ["BEGIN:VCALENDAR", "VERSION:2.0", ...vevent("outside", "20261129T230000Z"), ...vevent("inside", "20261130T010000Z"), "END:VCALENDAR"].join("\r\n");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(feed)));
    const upserts: MirrorItem[] = [];
    const mirror = { all: async () => new Map(), upsert: async (item: MirrorItem) => (upserts.push(item), "created"), remove: async () => false } as unknown as Mirror;

    await provider.sync({ integration: {} as Integration, secret: "https://example.com/feed.ics", config: {}, cursor: {}, mirror, now: Date.parse("2026-12-02T00:00:00Z"), patchSecret: async () => "", saveCursor: async () => {} });

    expect(upserts.map((u) => u.title)).toEqual(["inside"]);
  });
});
