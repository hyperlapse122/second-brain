import { describe, expect, it, vi } from "vitest";
import { notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import type { Access } from "./access.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));

const { findNotesForMention } = await import("./mention.ts");

const owner: Access = { actor: "owner", channel: "web", client: "dashboard", workspaces: "all", defaultWorkspaceId: "ws_a", canWrite: true };

async function seed() {
  const store = testDb();
  state.db = store.db;
  await store.db.insert(workspaces).values([
    { id: "ws_a", slug: "a", name: "A" },
    { id: "ws_b", slug: "b", name: "B" },
  ]);
  const base = { workspaceId: "ws_a", source: "web", createdAt: 1 } as const;
  await store.db.insert(notes).values([
    { ...base, id: "n_old", title: "주간 회의", content: "안건", updatedAt: 10 },
    { ...base, id: "n_new", title: "", content: "회의록 정리", updatedAt: 30 },
    { ...base, id: "n_gone", title: "회의 취소", content: "x", updatedAt: 40, deletedAt: 50 },
    { ...base, id: "n_other", workspaceId: "ws_b", title: "회의 B", content: "x", updatedAt: 20 },
    { ...base, id: "n_percent", title: "100% 달성", content: "x", updatedAt: 5 },
    { ...base, id: "n_under", title: "a_b", content: "x", updatedAt: 4 },
    { ...base, id: "n_plain", title: "axb", content: "x", updatedAt: 3 },
    { ...base, id: "n_slash", title: "경로 a\\b", content: "x", updatedAt: 2 },
  ]);
}

const idsOf = async (query: string, options?: Parameters<typeof findNotesForMention>[2]) =>
  (await findNotesForMention(owner, query, options)).map((n) => n.id);

describe("findNotesForMention", () => {
  it("matches title or content, newest edit first, and skips the trash", async () => {
    await seed();
    expect(await idsOf("회의")).toEqual(["n_new", "n_other", "n_old"]);
  });

  it("lists the latest notes for an empty query, up to the limit", async () => {
    await seed();
    expect(await idsOf("", { limit: 2 })).toEqual(["n_new", "n_other"]);
    expect(await idsOf("  ", { limit: 2 })).toEqual(["n_new", "n_other"]);
  });

  it("treats %, _ and a backslash in the query as plain characters", async () => {
    await seed();
    expect(await idsOf("100%")).toEqual(["n_percent"]);
    expect(await idsOf("a_b")).toEqual(["n_under"]);
    expect(await idsOf("a\\b")).toEqual(["n_slash"]);
    expect(await idsOf("%")).toEqual(["n_percent"]);
  });

  it("stays inside one workspace when asked, and inside the caller's grant", async () => {
    await seed();
    expect(await idsOf("회의", { workspace: "b" })).toEqual(["n_other"]);
    const granted: Access = { ...owner, actor: "mcp:x", channel: "mcp", workspaces: new Set(["ws_b"]) };
    expect((await findNotesForMention(granted, "회의")).map((n) => n.id)).toEqual(["n_other"]);
  });
});
