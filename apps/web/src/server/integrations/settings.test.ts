import { expect, it, vi } from "vitest";
import { workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import type { Access } from "../domain/access.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));

const { listInboundRoutes, saveInboundSettings } = await import("./settings.ts");

const owner: Access = { actor: "owner", channel: "web", client: "dashboard", workspaces: "all", defaultWorkspaceId: "ws_a", canWrite: true };

it("reserves a sender once across workspaces and releases it on removal", async () => {
  const { db, sqlite } = testDb();
  state.db = db;
  try {
    await db.insert(workspaces).values([{ id: "a", slug: "a", name: "A" }, { id: "b", slug: "b", name: "B" }]);
    const save = (workspace: string, ...allow: string[]) => saveInboundSettings(owner, { workspace, allow });
    const results = await Promise.allSettled([save("a", "@EXAMPLE.com"), save("b", "@example.com")]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const routes = await listInboundRoutes(owner);
    expect(routes).toHaveLength(1);
    const winner = routes[0]!.workspaceId;
    const other = winner === "a" ? "b" : "a";
    await save(other, "@other.com");
    await expect(save(other, "@example.com")).rejects.toThrow("already sends mail");
    await save(winner);
    expect((await save(other, "@example.com")).allow).toEqual(["@example.com"]);
  } finally {
    sqlite.close();
  }
});

it("saves a retry while an earlier settings query is still pending", async () => {
  const { db, sqlite, hooks } = testDb();
  state.db = db;
  try {
    await db.insert(workspaces).values({ id: "a", slug: "a", name: "A" });
    const save = () => saveInboundSettings(owner, { workspace: "a", allow: ["@example.com"] });
    let queries = 0;
    const pending = new Promise<void>((started) => {
      hooks.beforeQuery = async () => {
        if (++queries === 2) {
          started();
          await new Promise(() => {});
        }
      };
    });
    void save();
    await pending;
    expect((await save()).allow).toEqual(["@example.com"]);
  } finally {
    sqlite.close();
  }
});
