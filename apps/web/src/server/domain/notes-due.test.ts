import { expect, it, vi } from "vitest";
import { notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import { ownerAccess } from "./access.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));

const { listNotes } = await import("./notes.ts");

const DAY = 86_400_000;

it("dueOnly lists late tasks and coming events, but no calendar event that has started", async () => {
  const { db } = testDb();
  state.db = db;
  await db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
  const now = Date.now();
  const note = (id: string, source: string, dueAt: number | null) => ({ id, workspaceId: "ws_1", title: id, content: id, source, dueAt });
  await db.insert(notes).values([
    note("past ical event", "ical", now - 3 * DAY),
    note("past outlook event", "outlook-calendar", now - 2 * DAY),
    note("late task", "web", now - DAY),
    note("coming event", "outlook-calendar", now + DAY),
    note("no due date", "web", null),
  ]);

  const ids = async (dueOnly: boolean) => (await listNotes(ownerAccess("web"), { dueOnly })).map((n) => n.id);

  expect(await ids(true)).toEqual(["late task", "coming event"]);
  expect(await ids(false)).toHaveLength(5);
});
