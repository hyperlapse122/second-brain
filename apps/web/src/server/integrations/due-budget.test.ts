import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { integrations, workspaces } from "../db/schema.ts";
import { queriesLeft, resetQueryBudget } from "../db/query-budget.ts";
import { testDb } from "../db/test-sqlite.ts";
import type { Provider } from "./types.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown, provider: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "test-key" } }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("./registry.ts", () => ({ loadProvider: async () => state.provider }));

const { syncDueIntegrations } = await import("./service.ts");

/** The cost of the worst Drive run (google.ts, `MAX_PAGES_PER_RUN`); the sync below spends it as real queries. */
const WORST_RUN = 271;

let store: ReturnType<typeof testDb>;

beforeEach(async () => {
  store = testDb();
  state.db = store.db;
  resetQueryBudget();
  await store.db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
  for (let i = 0; i < 5; i++) {
    await store.db.insert(integrations).values({ id: `int_${i}`, provider: "google", name: `Drive ${i}`, workspaceId: "ws_1", secretEnc: "", status: "active", config: {}, cursor: {} });
  }
});

/** A provider that spends `queries` D1 queries, then fails when `fail` is set. */
function spending(queries: number, fail = false): Provider {
  return {
    parseConfig: (raw) => raw as Record<string, unknown>,
    validate: async () => ({ label: "" }),
    sync: async () => {
      for (let i = 0; i < queries; i++) await store.db.select({ id: integrations.id }).from(integrations).limit(1);
      if (fail) throw new Error("source unavailable");
      return { cursor: {}, created: 0, updated: 0, removed: 0 };
    },
  };
}

describe("syncDueIntegrations budget", () => {
  it("keeps five worst-case rows within D1's limit and records every failure it runs", async () => {
    state.provider = spending(WORST_RUN, true);
    resetQueryBudget();
    const ran = await syncDueIntegrations(5);
    expect(ran).toBeLessThan(5);
    expect(queriesLeft()).toBeGreaterThanOrEqual(0);
    const rows = await store.db.select().from(integrations);
    const failed = rows.filter((r) => r.status === "error");
    expect(failed).toHaveLength(ran);
    expect(failed.every((r) => r.lastError === "source unavailable")).toBe(true);
    // The rows left over are still due, and go first next time.
    const left = rows.filter((r) => r.lastAttemptAt == null);
    expect(left).toHaveLength(5 - ran);
  });

  it("runs all five rows when they are cheap", async () => {
    state.provider = spending(10);
    expect(await syncDueIntegrations(5)).toBe(5);
    expect((await store.db.select().from(integrations).where(eq(integrations.status, "active"))).length).toBe(5);
  });

  it("counts what ran earlier in the invocation", async () => {
    state.provider = spending(10);
    for (let i = 0; i < 700; i++) await store.db.select({ id: integrations.id }).from(integrations).limit(1);
    expect(await syncDueIntegrations(5)).toBe(0);
  });
});
