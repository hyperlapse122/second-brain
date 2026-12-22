import { describe, expect, it, vi } from "vitest";
import { notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import { ownerAccess } from "./access.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));

const { brief } = await import("./brief.ts");

const DAY = 86_400_000;

describe("brief", () => {
  it("lists past tasks as overdue but not past calendar events, and keeps coming events", async () => {
    const { db } = testDb();
    state.db = db;
    await db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
    const now = Date.now();
    const note = (id: string, source: string, kind: "task" | "meeting", dueAt: number) => ({ id, workspaceId: "ws_1", title: id, content: id, source, kind, dueAt });
    await db.insert(notes).values([
      note("past ical event", "ical", "meeting", now - 3 * DAY),
      note("past outlook event", "outlook-calendar", "meeting", now - 2 * DAY),
      note("late task", "web", "task", now - DAY),
      note("late meeting follow-up", "web", "meeting", now - DAY / 2),
      note("coming event", "outlook-calendar", "meeting", now + DAY),
    ]);

    const result = await brief(ownerAccess("web"), "ws_1");

    expect(result.overdue.map((n) => n.id)).toEqual(["late task", "late meeting follow-up"]);
    expect(result.upcoming.map((n) => n.id)).toEqual(["coming event"]);
  });
});
