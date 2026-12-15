import { describe, expect, it, vi } from "vitest";
import { queriesSpent, withQueryBudget } from "./query-budget.ts";
import { integrations } from "./schema.ts";

/** A D1 binding that answers every statement with no rows and keeps the statements it was asked to prepare. */
const d1 = vi.hoisted(() => {
  const prepared: string[] = [];
  const real = new Set<unknown>();
  const statement = (sql: string) => {
    const self = {
      sql,
      bind: () => self,
      run: async () => ({ results: [], success: true, meta: {} }),
      all: async () => ({ results: [], success: true, meta: {} }),
      raw: async () => [],
      first: async () => null,
    };
    real.add(self);
    return self;
  };
  return {
    prepared,
    binding: {
      prepare: (sql: string) => (prepared.push(sql), statement(sql)),
      // The real D1 rejects anything but its own statement objects.
      batch: async (statements: unknown[]) => {
        if (!statements.every((s) => real.has(s))) throw new Error("Illegal invocation");
        return statements.map(() => ({ results: [], success: true, meta: {} }));
      },
      marker: "kept",
    },
  };
});
vi.mock("cloudflare:workers", () => ({ env: { DB: d1.binding } }));

const { db } = await import("./client.ts");

describe("db()", () => {
  it("counts one query per statement executed, a batch's included", async () => {
    const spent = await withQueryBudget(async () => {
      await db().select().from(integrations).limit(1);
      expect(queriesSpent()).toBe(1);
      await db().batch([db().select().from(integrations).limit(1), db().update(integrations).set({ name: "x" }), db().delete(integrations)]);
      return queriesSpent();
    });

    expect(spent).toBe(4);
    // A statement D1 never runs is not a query: drizzle prepares a batch statement without parameters twice.
    expect(d1.prepared.length).toBeGreaterThan(spent);
  });

  it("counts into the budget of the invocation that sent the statement, not another that overlaps it", async () => {
    const run = (queries: number, gate: Promise<void>) =>
      withQueryBudget(async () => {
        for (let i = 0; i < queries; i++) {
          await gate;
          await db().select().from(integrations).limit(1);
        }
        return queriesSpent();
      });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = run(3, gate);
    const second = run(5, gate);
    release();

    expect(await Promise.all([first, second])).toEqual([3, 5]);
  });

  it("counts nothing outside a budget", async () => {
    await db().select().from(integrations).limit(1);
    expect(queriesSpent()).toBe(0);
  });
});
