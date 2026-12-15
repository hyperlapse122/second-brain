import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { integrations, workspaces } from "../db/schema.ts";
import { queriesLeft, queriesSpent, withQueryBudget } from "../db/query-budget.ts";
import { testDb } from "../db/test-sqlite.ts";
import { QUERIES } from "./query-cost.ts";
import type { Provider } from "./types.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown, providers: {} as Record<string, unknown> }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "test-key" } }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("./registry.ts", () => ({ loadProvider: async (name: string) => state.providers[name] }));

const { syncDueIntegrations } = await import("./service.ts");

/** The worst Drive run (google.ts, `MAX_PAGES_PER_RUN`); the fake provider spends it as real queries. */
const WORST_RUN = 281;
/** The margin `syncDueIntegrations` keeps out of the budget. */
const SAFETY_MARGIN = 30;

let store: ReturnType<typeof testDb>;

async function addRow(id: string, provider: "google" | "ical" | "bogus", lastAttemptAt: number | null) {
  await store.db.insert(integrations).values({ id, provider: provider as "google", name: id, workspaceId: "ws_1", secretEnc: "", status: "active", config: {}, cursor: {}, lastAttemptAt });
}

afterEach(() => vi.restoreAllMocks());

beforeEach(async () => {
  store = testDb();
  state.db = store.db;
  await store.db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
});

/** A provider that declares `maxQueries`, spends `spends` real D1 queries, then fails when `fail` is set. */
function spending(maxQueries: number, spends: number, fail = false): Provider {
  return {
    maxQueries,
    parseConfig: (raw) => raw as Record<string, unknown>,
    validate: async () => ({ label: "" }),
    sync: async () => {
      for (let i = 0; i < spends; i++) await store.db.select({ id: integrations.id }).from(integrations).limit(1);
      if (fail) throw new Error("source unavailable");
      return { cursor: {}, created: 0, updated: 0, removed: 0 };
    },
  };
}

describe("syncDueIntegrations budget", () => {
  it("keeps five worst-case rows within D1's limit and records every failure it runs", async () => {
    for (let i = 0; i < 5; i++) await addRow(`int_${i}`, "google", null);
    state.providers.google = spending(WORST_RUN, WORST_RUN, true);
    const { ran, spent } = await withQueryBudget(async () => ({ ran: await syncDueIntegrations(5), spent: queriesSpent() }));

    expect(ran).toBeLessThan(5);
    expect(spent).toBeLessThanOrEqual(1000);
    const rows = await store.db.select().from(integrations);
    expect(rows.filter((r) => r.status === "error")).toHaveLength(ran);
    expect(rows.filter((r) => r.status === "error").every((r) => r.lastError === "source unavailable")).toBe(true);
    // The rows left are unstamped, so they stay first in the due list.
    expect(rows.filter((r) => r.lastAttemptAt == null)).toHaveLength(5 - ran);
  });

  it("skips a row that does not fit but still runs a cheaper one after it", async () => {
    await addRow("big", "google", 1);
    await addRow("small", "ical", 2);
    state.providers.google = spending(600, 600);
    state.providers.ical = spending(50, 10);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { ran, left } = await withQueryBudget(async () => {
      for (let i = 0; i < 500; i++) await store.db.select({ id: integrations.id }).from(integrations).limit(1);
      return { ran: await syncDueIntegrations(5), left: queriesLeft() };
    });

    expect(ran).toBe(1);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("skipped"), "big", "google", expect.objectContaining({ left: expect.any(Number), needed: 603 }));
    expect((await store.db.select().from(integrations).where(eq(integrations.id, "big")).get())?.lastAttemptAt).toBe(1);
    expect((await store.db.select().from(integrations).where(eq(integrations.id, "small")).get())?.lastAttemptAt).toBeGreaterThan(2);
  });

  it("counts a run's own bookkeeping in the cost of a row", async () => {
    await addRow("only", "ical", null);
    state.providers.ical = spending(100, 0);
    const ran = await withQueryBudget(async () => {
      for (let i = 0; i < 1000 - SAFETY_MARGIN - 100 - QUERIES.run; i++) await store.db.select({ id: integrations.id }).from(integrations).limit(1);
      return syncDueIntegrations(5);
    });
    expect(ran).toBe(0);
  });

  it("counts what a finished row still has in flight, so enrichment landing late cannot push the invocation past the limit", async () => {
    for (let i = 0; i < 3; i++) await addRow(`int_${i}`, "ical", null);
    const pending: Promise<void>[] = [];
    state.providers.ical = {
      ...spending(450, 0),
      // The sync resolves at once; 450 queries (a note's enrichment, say) land afterwards.
      sync: async () => {
        pending.push(
          (async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            for (let i = 0; i < 450; i++) await store.db.select({ id: integrations.id }).from(integrations).limit(1);
          })(),
        );
        return { cursor: {}, created: 0, updated: 0, removed: 0 };
      },
    } satisfies Provider;
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const { ran, spent } = await withQueryBudget(async () => {
      const done = await syncDueIntegrations(5);
      await Promise.all(pending);
      return { ran: done, spent: queriesSpent() };
    });

    expect(ran).toBe(2);
    expect(spent).toBeLessThanOrEqual(1000);
  });

  it("stamps a row whose provider cannot be loaded and writes its error, and the rows after it still run", async () => {
    await addRow("broken", "bogus", null);
    await addRow("fine", "ical", 5);
    state.providers.ical = spending(50, 5);
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(await withQueryBudget(() => syncDueIntegrations(5))).toBe(2);

    const broken = await store.db.select().from(integrations).where(eq(integrations.id, "broken")).get();
    expect(broken).toMatchObject({ status: "error" });
    expect(broken?.lastAttemptAt).not.toBeNull();
    expect(broken?.lastError).toBeTruthy();
  });
});
