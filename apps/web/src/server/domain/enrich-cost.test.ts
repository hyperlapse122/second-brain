import { describe, expect, it, vi } from "vitest";
import { notes, workspaces } from "../db/schema.ts";
import { queriesSpent, withQueryBudget } from "../db/query-budget.ts";
import { testDb } from "../db/test-sqlite.ts";
import { QUERIES } from "../integrations/query-cost.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("@tanstack/ai", () => ({ chat: vi.fn(), maxIterations: vi.fn() }));
vi.mock("../ai/llm.ts", () => ({ fastModel: vi.fn(), hasLlm: () => true }));
vi.mock("./vectors.ts", () => ({ searchVectors: vi.fn(), upsertNoteVectors: vi.fn() }));

const { chat } = await import("@tanstack/ai");
const { searchVectors, upsertNoteVectors } = await import("./vectors.ts");
const { enrichNote } = await import("./enrich.ts");

describe("enrichment of a mirrored note", () => {
  it("stays within the queries a sync reserves for it, with the most links it infers", async () => {
    const store = testDb();
    state.db = store.db;
    await store.db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
    const base = { workspaceId: "ws_1", title: "t", content: "c", source: "m365", createdAt: 1, updatedAt: 1 } as const;
    const ids = ["n_0", "n_1", "n_2", "n_3", "n_4", "n_5", "n_6"];
    await store.db.insert(notes).values(ids.map((id) => ({ ...base, id })));
    vi.mocked(upsertNoteVectors).mockResolvedValue({ first: [0], count: 1 } as never);
    vi.mocked(searchVectors).mockResolvedValue(ids.slice(1).map((noteId) => ({ noteId, score: 0.95 })) as never);
    vi.mocked(chat).mockResolvedValue({ title: "", kind: "note", tags: ["a"], dueAt: null, containerId: null, newContainer: null, summary: "", highlights: [] } as never);

    const spent = await withQueryBudget(async () => {
      await enrichNote("n_0", { original: "the mail" });
      return queriesSpent();
    });

    expect((await store.db.select().from(notes)).find((n) => n.id === "n_0")?.enrichState).toBe("done");
    expect(spent).toBeLessThanOrEqual(QUERIES.enrichment);
  });
});
