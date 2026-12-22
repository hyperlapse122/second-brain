import { describe, expect, it } from "vitest";
import { testDb } from "../db/test-sqlite.ts";
import { accountConnections, integrations, workspaces } from "../db/schema.ts";
import { dueIntegrations } from "./due.ts";

describe("dueIntegrations", () => {
  it("puts the integration whose last run started most recently, and never finished, at the back", async () => {
    const { db } = testDb();
    await db.insert(workspaces).values({ id: "ws", slug: "ws", name: "W" });
    const add = (id: string, status: "active" | "error" | "paused" | "signin", lastAttemptAt: number | null) =>
      db.insert(integrations).values({ id, provider: "imap", name: id, workspaceId: "ws", secretEnc: "", status, lastAttemptAt });
    await add("crashed", "active", 3_000);
    await add("older", "error", 1_000);
    await add("newer", "active", 2_000);
    await add("fresh", "active", null);
    await add("paused", "paused", null);
    await add("signin", "signin", null);
    expect((await dueIntegrations(db, 10)).map((r) => r.id)).toEqual(["fresh", "older", "newer", "crashed"]);
    expect((await dueIntegrations(db, 2)).map((r) => r.id)).toEqual(["fresh", "older"]);
  });

  it("lists a row that reads through an account sign-in only while that connection is active", async () => {
    const { db } = testDb();
    await db.insert(workspaces).values({ id: "ws", slug: "ws", name: "W" });
    await db.insert(integrations).values({ id: "gh", provider: "github", name: "gh", workspaceId: "ws", secretEnc: "", status: "active" });
    const due = async () => (await dueIntegrations(db, 10)).map((r) => r.id);

    expect(await due()).toEqual([]);
    await db.insert(accountConnections).values({ provider: "github" });
    expect(await due()).toEqual([]);
    await db.update(accountConnections).set({ status: "active" });
    expect(await due()).toEqual(["gh"]);
  });
});
