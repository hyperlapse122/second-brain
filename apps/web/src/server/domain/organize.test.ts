import { expect, it, vi } from "vitest";
import { workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import type { Access } from "./access.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));

const { ensureContainer } = await import("./organize.ts");

const owner: Access = { actor: "owner", channel: "web", client: "dashboard", workspaces: "all", defaultWorkspaceId: "ws_a", canWrite: true };

it("creates one active container for concurrent requests with equivalent names", async () => {
  const { db, sqlite } = testDb();
  state.db = db;
  try {
    await db.insert(workspaces).values({ id: "ws_a", slug: "a", name: "A" });
    const results = await Promise.all(["Project", " project "].map((name) =>
      ensureContainer(owner, "ws_a", { kind: "project", name, description: "", outcome: "" }),
    ));
    expect(results.filter((result) => result.created)).toHaveLength(1);
    expect(results[0]?.container.id).toBe(results[1]?.container.id);
  } finally {
    sqlite.close();
  }
});
