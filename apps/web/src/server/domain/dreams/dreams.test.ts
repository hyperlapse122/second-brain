import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { dreamProposals, events, links, noteVersions, notes, workspaces, type Note } from "../../db/schema.ts";
import { queriesSpent, withQueryBudget } from "../../db/query-budget.ts";
import { testDb } from "../../db/test-sqlite.ts";
import { ownerAccess } from "../access.ts";

const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));
vi.mock("../../db/client.ts", () => ({ db: () => database.current }));
vi.mock("@tanstack/ai", () => ({ chat: vi.fn(), maxIterations: vi.fn() }));
vi.mock("../../ai/llm.ts", () => ({ fastModel: vi.fn(), smartModel: vi.fn(), hasLlm: () => true }));
vi.mock("../vectors.ts", () => ({ searchVectors: vi.fn(), upsertNoteVectors: vi.fn(), deleteNoteVectors: vi.fn() }));

const { chat } = await import("@tanstack/ai");
const { runDreams } = await import("./run.ts");
const { MAX_JUDGMENTS } = await import("./pairs.ts");
const { listDreams, resolveDream } = await import("./proposals.ts");
const { brief } = await import("../brief.ts");
const { MAX_RETAG_NOTES } = await import("./kinds.ts");

const owner = ownerAccess("web");
let store: ReturnType<typeof testDb>;
const db = () => store.db;

beforeEach(async () => {
  vi.mocked(chat).mockReset();
  store = testDb();
  database.current = store.db;
  await db().insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
});

const addNote = (id: string, over: Partial<typeof notes.$inferInsert> = {}) =>
  db().insert(notes).values({ id, workspaceId: "ws_1", title: `title ${id}`, content: `content ${id}`, createdAt: Number(id.replace(/\D/g, "") || 1) * 1000, updatedAt: 1, ...over });

const addLink = (sourceId: string, targetId: string, over: Partial<typeof links.$inferInsert> = {}) =>
  db().insert(links).values({ sourceId, targetId, type: "duplicate_of", provenance: "inferred", weight: 0.95, createdAt: 1_000, ...over });

const noteOf = (id: string) => db().select().from(notes).where(eq(notes.id, id)).get() as Promise<Note>;
const proposals = () => db().select().from(dreamProposals);

const distinct = { verdict: "distinct", newer: null, reason: "다른 이야기예요", merged: null } as const;
const duplicate = { verdict: "duplicate", newer: null, reason: "같은 내용이에요", merged: { title: "합친 노트", content: "합친 내용", tags: ["Merged", "x"] } } as const;
const supersedes = (newer: "A" | "B") => ({ verdict: "supersedes", newer, reason: "새 노트가 최신이에요", merged: null }) as const;

/** Notes n1..nCount, each linked to the next with a link created at its own time. */
async function chain(count: number) {
  for (let i = 1; i <= count; i++) await addNote(`n${i}`);
  for (let i = 1; i < count; i++) await addLink(`n${i}`, `n${i + 1}`, { createdAt: i * 100 });
}

describe("pair candidates", () => {
  it("judges a strong inferred link and stores nothing for a distinct verdict", async () => {
    await addNote("n1");
    await addNote("n2");
    await addLink("n1", "n2");
    vi.mocked(chat).mockResolvedValue(distinct);

    expect(await runDreams()).toEqual({ created: 0, judged: 1 });
    expect(await proposals()).toEqual([]);
  });

  it("ignores links below the similarity threshold, explicit links, and other link types", async () => {
    for (const id of ["n1", "n2", "n3", "n4", "n5", "n6"]) await addNote(id);
    await addLink("n1", "n2", { weight: 0.84 });
    await addLink("n2", "n3", { provenance: "explicit" });
    await addLink("n3", "n4", { type: "supersedes" });
    await addLink("n5", "n6", { weight: 0.85, type: "relates_to" });
    vi.mocked(chat).mockResolvedValue(distinct);

    expect((await runDreams()).judged).toBe(1);
  });

  it("does not judge the same pair again on the next night", async () => {
    await chain(3);
    vi.mocked(chat).mockResolvedValue(distinct);

    await runDreams();
    expect(vi.mocked(chat)).toHaveBeenCalledTimes(2);
    await runDreams();
    expect(vi.mocked(chat)).toHaveBeenCalledTimes(2);

    await addNote("n4");
    await addLink("n3", "n4", { createdAt: 9_000 });
    await runDreams();
    expect(vi.mocked(chat)).toHaveBeenCalledTimes(3);
  });

  it("skips a link whose reverse link was created earlier", async () => {
    await addNote("n1");
    await addNote("n2");
    await addLink("n1", "n2", { createdAt: 500 });
    await addLink("n2", "n1", { createdAt: 400 });
    vi.mocked(chat).mockResolvedValue(distinct);

    expect((await runDreams()).judged).toBe(1);
  });

  it("judges a pair once when both directions were created in the same millisecond", async () => {
    await addNote("n1");
    await addNote("n2");
    await addLink("n1", "n2", { createdAt: 500 });
    await addLink("n2", "n1", { createdAt: 500 });
    vi.mocked(chat).mockResolvedValue(distinct);

    expect((await runDreams()).judged).toBe(1);
  });

  it("leaves out mail and mirror notes, reviews, trashed notes, and pairs across workspaces", async () => {
    await db().insert(workspaces).values({ id: "ws_2", slug: "v", name: "V" });
    await addNote("n1");
    for (const [id, over] of [
      ["n2", { source: "m365" }],
      ["n3", { kind: "review" }],
      ["n4", { deletedAt: 5 }],
      ["n5", { workspaceId: "ws_2" }],
    ] as const) {
      await addNote(id, over);
      await addLink("n1", id);
    }
    vi.mocked(chat).mockResolvedValue(distinct);

    expect(await runDreams()).toEqual({ created: 0, judged: 0 });
    expect(vi.mocked(chat)).not.toHaveBeenCalled();
  });

  it("leaves out notes of an archived workspace", async () => {
    await db().insert(workspaces).values({ id: "ws_old", slug: "old", name: "Old", status: "archived" });
    await addNote("n1", { workspaceId: "ws_old" });
    await addNote("n2", { workspaceId: "ws_old" });
    await addLink("n1", "n2");

    expect((await runDreams()).judged).toBe(0);
  });

  it("judges at most ten pairs a night and finishes the rest the next night", async () => {
    await chain(MAX_JUDGMENTS + 3);
    vi.mocked(chat).mockResolvedValue(distinct);

    expect((await runDreams()).judged).toBe(MAX_JUDGMENTS);
    expect((await runDreams()).judged).toBe(2);
    expect((await runDreams()).judged).toBe(0);
  });

  it("spends well under D1's query limit on the busiest night", async () => {
    await chain(121);
    vi.mocked(chat).mockResolvedValue(duplicate);

    const spent = await withQueryBudget(async () => {
      await runDreams();
      return queriesSpent();
    });
    expect(spent).toBeLessThan(150);
  });

  it("does not drop links that share the creation time of the tenth", async () => {
    for (let i = 1; i <= 13; i++) await addNote(`n${i}`);
    for (let i = 2; i <= 13; i++) await addLink("n1", `n${i}`, { createdAt: 700 });
    vi.mocked(chat).mockResolvedValue(distinct);

    expect((await runDreams()).judged).toBe(10);
    expect((await runDreams()).judged).toBe(2);
  });

  it("stops at a failing model call and tries that pair again the next night", async () => {
    await chain(4);
    vi.mocked(chat).mockResolvedValueOnce(duplicate).mockRejectedValueOnce(new Error("overloaded"));

    expect(await runDreams()).toEqual({ created: 1, judged: 1 });
    expect(vi.mocked(chat)).toHaveBeenCalledTimes(2);

    vi.mocked(chat).mockResolvedValue(distinct);
    expect((await runDreams()).judged).toBe(2);
    expect(vi.mocked(chat)).toHaveBeenCalledTimes(4);
  });
});

describe("judgments", () => {
  beforeEach(async () => {
    await addNote("n1", { tags: ["a"] });
    await addNote("n2", { tags: ["b"] });
    await addLink("n2", "n1");
  });

  it("proposes merging a duplicate into the older note", async () => {
    vi.mocked(chat).mockResolvedValue(duplicate);

    expect(await runDreams()).toEqual({ created: 1, judged: 1 });
    const [row] = await proposals();
    expect(row).toMatchObject({
      workspaceId: "ws_1",
      key: "pair:n1:n2",
      status: "pending",
      reason: "같은 내용이에요",
      basis: { n1: 1, n2: 1 },
      change: { kind: "merge", keepId: "n1", absorbIds: ["n2"], title: "합친 노트", content: "합친 내용", tags: ["merged", "x"] },
    });
    expect((await noteOf("n1")).content).toBe("content n1");
    expect((await noteOf("n2")).deletedAt).toBeNull();
  });

  it("proposes deprecating the outdated note the model names", async () => {
    vi.mocked(chat).mockResolvedValue(supersedes("A"));

    await runDreams();
    expect((await proposals())[0]?.change).toEqual({ kind: "supersede", newerId: "n1", olderId: "n2" });
  });

  it("proposes nothing for a duplicate verdict that carries no merged text", async () => {
    vi.mocked(chat).mockResolvedValue({ ...duplicate, merged: null });

    expect(await runDreams()).toEqual({ created: 0, judged: 1 });
  });

  it("does not propose a pair the owner already dismissed", async () => {
    vi.mocked(chat).mockResolvedValue(supersedes("B"));
    await runDreams();
    await resolveDream(owner, (await proposals())[0]!.id, "dismiss");
    await db().delete(links);
    await addLink("n2", "n1", { createdAt: 2_000 });
    vi.mocked(chat).mockClear();

    expect(await runDreams()).toEqual({ created: 0, judged: 0 });
    expect(vi.mocked(chat)).not.toHaveBeenCalled();
    expect(await proposals()).toHaveLength(1);
  });
});

describe("retag", () => {
  const tagged = async (tags: string[][]) => {
    for (const [i, t] of tags.entries()) await addNote(`t${i}`, { tags: t });
  };

  it("proposes the most used spelling, ties going to the shortest", async () => {
    await tagged([["meeting-notes"], ["meeting_notes"], ["meeting_notes"], ["meetingnotes"], ["ab-c"], ["abc"], ["a_bc"]]);

    expect(await runDreams()).toMatchObject({ created: 2 });
    const changes = (await proposals()).map((p) => p.change);
    expect(changes).toContainEqual({ kind: "retag", from: ["meeting-notes", "meetingnotes"], to: "meeting_notes" });
    expect(changes).toContainEqual({ kind: "retag", from: ["a_bc", "ab-c"], to: "abc" });
  });

  it("leaves unique spellings and trashed notes alone", async () => {
    await tagged([["alpha"], ["beta"], ["gamma"]]);
    await addNote("gone", { tags: ["al-pha"], deletedAt: 1 });

    expect(await runDreams()).toEqual({ created: 0, judged: 0 });
  });

  const copies = (count: number, tags: string[]) => Array.from({ length: count }, () => tags);

  it("skips a group that would rewrite more than 100 notes", async () => {
    await tagged([...copies(60, ["ab"]), ...copies(60, ["a-b"]), ...copies(60, ["a_b"]), ["fine"], ["fi-ne"]]);

    await runDreams();
    expect((await proposals()).map((p) => p.change)).toEqual([{ kind: "retag", from: ["fi-ne"], to: "fine" }]);
  });

  it("proposes a group that rewrites exactly 100 notes", async () => {
    await tagged([...copies(50, ["ab"]), ...copies(50, ["a-b"]), ...copies(50, ["a_b"])]);

    await runDreams();
    expect(await proposals()).toHaveLength(1);
  });

  it("is idempotent, and a dismissed proposal is not proposed again", async () => {
    await tagged([["x-y"], ["xy"], ["xy"]]);

    expect((await runDreams()).created).toBe(1);
    expect((await runDreams()).created).toBe(0);
    expect(await proposals()).toHaveLength(1);

    await resolveDream(owner, (await proposals())[0]!.id, "dismiss");
    expect((await runDreams()).created).toBe(0);
    expect((await proposals())[0]?.status).toBe("dismissed");
  });
});

describe("applying and reverting", () => {
  async function propose(judgment: unknown) {
    vi.mocked(chat).mockResolvedValue(judgment as never);
    await runDreams();
    return (await proposals())[0]!;
  }

  async function seedPair() {
    await addNote("n1", { tags: ["a"] });
    await addNote("n2", { tags: ["b"] });
    await addLink("n1", "n2");
  }

  describe("merge", () => {
    beforeEach(seedPair);

    it("writes the merged note, trashes the other, and links them", async () => {
      const row = await propose(duplicate);
      const done = await resolveDream(owner, row.id, "apply");

      expect(done).toMatchObject({ status: "applied", applied: { n1: 2 } });
      expect(await noteOf("n1")).toMatchObject({ title: "합친 노트", content: "합친 내용", tags: ["merged", "x"], version: 2 });
      expect((await noteOf("n2")).deletedAt).not.toBeNull();
      expect(await db().select().from(links).where(eq(links.type, "supersedes"))).toMatchObject([{ sourceId: "n1", targetId: "n2" }]);
      expect((await db().select().from(noteVersions).where(eq(noteVersions.noteId, "n1")))[0]?.reason).toBe("dream");
      expect((await db().select().from(events).where(eq(events.noteId, "n1"))).map((e) => e.action)).toContain("dream");
    });

    it("reverts to the notes as they were", async () => {
      const row = await propose(duplicate);
      await resolveDream(owner, row.id, "apply");
      const done = await resolveDream(owner, row.id, "revert");

      expect(done.status).toBe("reverted");
      expect(await noteOf("n1")).toMatchObject({ title: "title n1", content: "content n1", tags: ["a"] });
      expect((await noteOf("n2")).deletedAt).toBeNull();
      expect(await db().select().from(links).where(eq(links.type, "supersedes"))).toEqual([]);
    });

    it("refuses to revert once the kept note was edited, and changes nothing", async () => {
      const row = await propose(duplicate);
      await resolveDream(owner, row.id, "apply");
      await db().update(notes).set({ content: "my edit", version: 3 }).where(eq(notes.id, "n1"));

      await expect(resolveDream(owner, row.id, "revert")).rejects.toThrow("would undo that edit");
      expect((await proposals())[0]?.status).toBe("applied");
      expect((await noteOf("n1")).content).toBe("my edit");
      expect((await noteOf("n2")).deletedAt).not.toBeNull();
    });

    it("marks the proposal stale when a note changed since it was made, and changes nothing", async () => {
      const row = await propose(duplicate);
      await db().update(notes).set({ content: "edited meanwhile", version: 2 }).where(eq(notes.id, "n2"));

      await expect(resolveDream(owner, row.id, "apply")).rejects.toThrow("stale");
      expect((await proposals())[0]?.status).toBe("stale");
      expect((await noteOf("n1")).content).toBe("content n1");
      expect((await noteOf("n2")).deletedAt).toBeNull();
    });

    it("does nothing twice on a second apply", async () => {
      const row = await propose(duplicate);
      await resolveDream(owner, row.id, "apply");
      const again = await resolveDream(owner, row.id, "apply");

      expect(again.status).toBe("applied");
      expect((await noteOf("n1")).version).toBe(2);
      expect(await db().select().from(noteVersions).where(eq(noteVersions.noteId, "n1"))).toHaveLength(1);
    });

    it("applies once when two applies race", async () => {
      const row = await propose(duplicate);
      await Promise.allSettled([resolveDream(owner, row.id, "apply"), resolveDream(owner, row.id, "apply")]);

      expect((await noteOf("n1")).version).toBe(2);
      expect((await proposals())[0]?.status).toBe("applied");
    });

    it("cannot revert a proposal that was never applied", async () => {
      const row = await propose(duplicate);

      await expect(resolveDream(owner, row.id, "revert")).rejects.toThrow("pending");
    });

    it("is refused for a read-only client", async () => {
      const row = await propose(duplicate);

      await expect(resolveDream({ ...owner, canWrite: false }, row.id, "apply")).rejects.toThrow("read-only");
      expect((await proposals())[0]?.status).toBe("pending");
    });
  });

  describe("supersede", () => {
    beforeEach(seedPair);

    it("deprecates the older note, links the pair, and reverts", async () => {
      const row = await propose(supersedes("A"));
      await resolveDream(owner, row.id, "apply");

      expect(await noteOf("n2")).toMatchObject({ status: "deprecated", version: 2 });
      expect((await noteOf("n1")).status).toBe("canonical");
      expect(await db().select().from(links).where(eq(links.type, "supersedes"))).toMatchObject([{ sourceId: "n1", targetId: "n2" }]);

      await resolveDream(owner, row.id, "revert");
      expect((await noteOf("n2")).status).toBe("canonical");
      expect(await db().select().from(links).where(eq(links.type, "supersedes"))).toEqual([]);
    });

    it("refuses to revert after the deprecated note was edited", async () => {
      const row = await propose(supersedes("A"));
      await resolveDream(owner, row.id, "apply");
      await db().update(notes).set({ version: 5 }).where(eq(notes.id, "n2"));

      await expect(resolveDream(owner, row.id, "revert")).rejects.toThrow("would undo that edit");
      expect((await noteOf("n2")).status).toBe("deprecated");
    });

    it("goes stale when the newer note was trashed", async () => {
      const row = await propose(supersedes("A"));
      await db().update(notes).set({ deletedAt: 9 }).where(eq(notes.id, "n1"));

      await expect(resolveDream(owner, row.id, "apply")).rejects.toThrow("stale");
      expect((await noteOf("n2")).status).toBe("canonical");
    });
  });

  describe("retag", () => {
    beforeEach(async () => {
      await addNote("t1", { tags: ["x-y", "keep"] });
      await addNote("t2", { tags: ["xy"] });
      await addNote("t3", { tags: ["xy"] });
      await addNote("t4", { tags: ["x_y", "xy"] });
    });

    const retagRow = async () => (await runDreams(), (await proposals())[0]!);

    it("rewrites the tags of every note that holds a variant, and reverts", async () => {
      const row = await retagRow();
      expect(row.change).toEqual({ kind: "retag", from: ["x-y", "x_y"], to: "xy" });
      const done = await resolveDream(owner, row.id, "apply");

      expect(Object.keys(done.applied ?? {}).sort()).toEqual(["t1", "t4"]);
      expect((await noteOf("t1")).tags).toEqual(["xy", "keep"]);
      expect((await noteOf("t4")).tags).toEqual(["xy"]);
      expect((await noteOf("t2")).version).toBe(1);

      await resolveDream(owner, row.id, "revert");
      expect((await noteOf("t1")).tags).toEqual(["x-y", "keep"]);
      expect((await noteOf("t4")).tags).toEqual(["x_y", "xy"]);
    });

    it("reads the notes at apply time, so a note tagged since is rewritten too", async () => {
      const row = await retagRow();
      await addNote("t5", { tags: ["x-y"] });

      const done = await resolveDream(owner, row.id, "apply");
      expect(Object.keys(done.applied ?? {})).toContain("t5");
    });

    it("refuses to revert when one of the notes was edited after", async () => {
      const row = await retagRow();
      await resolveDream(owner, row.id, "apply");
      await db().update(notes).set({ version: 9 }).where(eq(notes.id, "t4"));

      await expect(resolveDream(owner, row.id, "revert")).rejects.toThrow("would undo that edit");
      expect((await noteOf("t1")).tags).toEqual(["xy", "keep"]);
    });

    it("goes stale when no note holds a variant any more", async () => {
      const row = await retagRow();
      await db().update(notes).set({ tags: ["xy"] });

      await expect(resolveDream(owner, row.id, "apply")).rejects.toThrow("stale");
      expect((await proposals())[0]?.status).toBe("stale");
    });

    it("dismisses without touching a note", async () => {
      const row = await retagRow();
      await resolveDream(owner, row.id, "dismiss");

      expect((await proposals())[0]?.status).toBe("dismissed");
      expect((await noteOf("t1")).version).toBe(1);
      await expect(resolveDream(owner, row.id, "apply")).rejects.toThrow("dismissed");
    });
  });
});

describe("the queue", () => {
  it("lists proposals with the titles of the notes they name and how many notes a retag rewrites", async () => {
    await addNote("n1", { title: "VPN 설정" });
    await addNote("n2", { title: "VPN 메모", tags: ["x-y"] });
    await addNote("n3", { tags: ["xy"] });
    await addLink("n1", "n2");
    vi.mocked(chat).mockResolvedValue(duplicate);
    await runDreams();

    const views = await listDreams(owner, { status: "pending" });
    const byKind = Object.fromEntries(views.map((v) => [v.change.kind, v]));
    expect(byKind.merge).toMatchObject({ titles: { n1: "VPN 설정", n2: "VPN 메모" }, affected: null });
    expect(byKind.retag).toMatchObject({ affected: 1 });
  });

  it("counts only pending proposals in the brief, for the workspaces asked", async () => {
    await db().insert(workspaces).values({ id: "ws_2", slug: "v", name: "V" });
    const row = (workspaceId: string, key: string, status: "pending" | "dismissed") => ({
      id: `dr_${key}`,
      workspaceId,
      key,
      status,
      reason: "r",
      change: { kind: "retag" as const, from: ["a"], to: "b" },
    });
    await db().insert(dreamProposals).values([row("ws_1", "a", "pending"), row("ws_1", "b", "dismissed"), row("ws_2", "c", "pending")]);

    expect((await brief(owner)).dreams).toEqual({ pending: 2 });
    expect((await brief(owner, "w")).dreams).toEqual({ pending: 1 });
  });
});
