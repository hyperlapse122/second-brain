import { apiError, briefResult, containerList, noteDetail, notePage, noteRow, recallResult, workspaceList } from "@h82/brain-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { containers, notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({
  env: { APP_ORIGIN: "https://brain.example", AI: { run: async () => Promise.reject(new Error("no model in tests")) } },
  waitUntil: () => undefined,
}));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("../domain/enrich.ts", () => ({ enrichNote: async () => {} }));
vi.mock("../domain/vectors.ts", () => ({ deleteNoteVectors: async () => {}, searchVectors: async () => [] }));

const { handleRest } = await import("./handler.ts");
const { ownerAccess } = await import("../domain/access.ts");
const { createToken } = await import("../domain/tokens.ts");
const { noteHistory } = await import("../domain/history.ts");

const owner = ownerAccess("web");
let db: ReturnType<typeof testDb>["db"];
/** A token for every workspace, defaulting to Personal. */
let token: string;
/** A token that only reaches Work. */
let workToken: string;

beforeEach(async () => {
  db = testDb().db;
  state.db = db;
  await db.insert(workspaces).values({ id: "ws_work", slug: "work", name: "Work" });
  token = (await createToken(owner, { name: "phone", workspaces: null })).plaintext;
  workToken = (await createToken(owner, { name: "work laptop", workspaces: ["work"] })).plaintext;
});

async function call(path: string, init: RequestInit & { as?: string } = {}) {
  const response = await handleRest(new Request(`https://brain.example/api/v1${path}`, { ...init, headers: { Authorization: `Bearer ${init.as ?? token}`, ...init.headers } }));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

async function read<T extends z.ZodType>(schema: T, path: string, init: RequestInit & { as?: string } = {}): Promise<z.infer<T>> {
  const { status, body } = await call(path, init);
  expect(status, JSON.stringify(body)).toBe(200);
  return schema.parse(body);
}

const post = (path: string, body?: unknown, as?: string) => call(path, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(as ? { as } : {}) });

async function refused(result: Promise<{ status: number; body: unknown }>, status: number, code: string) {
  const { status: got, body } = await result;
  expect(got, JSON.stringify(body)).toBe(status);
  expect(apiError.parse(body).error.code).toBe(code);
}

async function seed(id: string, values: Partial<typeof notes.$inferInsert> = {}) {
  await db.insert(notes).values({ id, workspaceId: "ws_personal", content: id, ...values });
}

async function seedContainer(id: string, values: Partial<typeof containers.$inferInsert> = {}) {
  await db.insert(containers).values({ id, workspaceId: "ws_personal", kind: "project", name: id, ...values });
}

describe("REST authentication", () => {
  it("answers 401 in the contract's error shape without a usable token", async () => {
    for (const as of ["sb_unknown", ""]) await refused(call("/workspaces", { as }), 401, "unauthorized");
  });
});

describe("GET /workspaces and /containers", () => {
  it("lists only what the token reaches, with active containers and their note counts", async () => {
    await seedContainer("c_move", { name: "Move", description: "Flat", deadlineAt: Date.UTC(2027, 0, 1) });
    await seedContainer("c_done", { name: "Done", status: "archived" });
    await seedContainer("c_work", { name: "Roadmap", workspaceId: "ws_work", kind: "area" });
    await seed("n_one", { containerId: "c_move" });

    const all = await read(containerList, "/containers");
    expect(all.containers.map((c) => c.id).sort()).toEqual(["c_move", "c_work"]);
    expect(all.containers.find((c) => c.id === "c_move")).toEqual({
      id: "c_move",
      workspace: "personal",
      kind: "project",
      name: "Move",
      description: "Flat",
      status: "active",
      deadline: "2027-01-01T00:00:00.000Z",
      noteCount: 1,
    });
    expect((await read(containerList, "/containers?workspace=work")).containers.map((c) => c.id)).toEqual(["c_work"]);
    expect((await read(containerList, "/containers", { as: workToken })).containers.map((c) => c.id)).toEqual(["c_work"]);
    await refused(call("/containers?workspace=personal", { as: workToken }), 403, "forbidden");
    expect((await read(workspaceList, "/workspaces", { as: workToken })).workspaces.map((w) => w.slug)).toEqual(["work"]);
  });
});

describe("GET /notes", () => {
  async function allPages(path: string) {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const page: z.infer<typeof notePage> = await read(notePage, `${path}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
      ids.push(...page.notes.map((n) => n.id));
      cursor = page.next;
    } while (cursor);
    return ids;
  }

  it("pages newest first without skipping or repeating notes that share a millisecond", async () => {
    await seed("n_old", { createdAt: 1000 });
    for (const id of ["n_a", "n_b", "n_c", "n_d"]) await seed(id, { createdAt: 2000 });
    await seed("n_new", { createdAt: 3000 });
    await seed("n_trashed", { createdAt: 4000, deletedAt: 5000 });

    for (const limit of [1, 2, 3, 6, 50]) {
      expect(await allPages(`/notes?limit=${limit}`), `limit ${limit}`).toEqual(["n_new", "n_d", "n_c", "n_b", "n_a", "n_old"]);
    }
  });

  it("filters by workspace, container, the inbox, and kind, and cuts content short", async () => {
    await seedContainer("c_move", { name: "Move" });
    await seed("n_filed", { containerId: "c_move", createdAt: 3000 });
    await seed("n_inbox", { kind: "task", content: "x".repeat(1000), createdAt: 2000 });
    await seed("n_work", { workspaceId: "ws_work", createdAt: 1000 });

    expect(await allPages("/notes?container=c_move")).toEqual(["n_filed"]);
    expect(await allPages("/notes?container=inbox")).toEqual(["n_inbox", "n_work"]);
    expect(await allPages("/notes?workspace=work")).toEqual(["n_work"]);
    expect(await allPages("/notes?kind=task")).toEqual(["n_inbox"]);
    expect((await read(notePage, "/notes?kind=task")).notes[0]!.content).toHaveLength(300);
    await refused(call("/notes?workspace=personal", { as: workToken }), 403, "forbidden");
    await refused(call("/notes?cursor=nonsense"), 400, "invalid");
    await refused(call("/notes?kind=nonsense"), 400, "invalid");
  });
});

describe("GET /notes/:id, /brief, and /recall", () => {
  it("answer in the contract's shapes", async () => {
    await seed("n_task", { title: "Renew passport", kind: "task", dueAt: Date.now() - 1000, externalUrl: "https://example.com/passport" });
    await seed("n_review", { kind: "review" });

    const detail = await read(noteDetail, "/notes/n_task");
    expect(detail.note).toMatchObject({ id: "n_task", url: "https://example.com/passport", trashed: false, content: "n_task" });
    const summary = await read(briefResult, "/brief");
    expect(summary.overdue.map((n) => n.id)).toEqual(["n_task"]);
    expect(summary.latestReview?.id).toBe("n_review");
    expect((await read(recallResult, "/recall?q=passport")).hits.map((n) => n.id)).toEqual(["n_task"]);
    await refused(call("/notes/n_task", { as: workToken }), 403, "forbidden");
    await refused(call("/notes/n_missing"), 404, "not_found");
  });

  it("keeps the answers for unknown paths and wrong methods", async () => {
    await refused(call("/nothing"), 404, "not_found");
    await refused(post("/nothing"), 405, "method_not_allowed");
    await refused(post("/brief"), 405, "method_not_allowed");
    await refused(call("/capture"), 405, "method_not_allowed");
  });
});

/** What every route that changes a note answers. */
async function changed(path: string, body?: unknown, as?: string) {
  const { status, body: answer } = await post(path, body, as);
  expect(status, JSON.stringify(answer)).toBe(200);
  return noteRow.parse(answer.note);
}

const inbox = async () => (await read(notePage, "/notes?container=inbox")).notes;
const events = async (noteId: string) => (await noteHistory(owner, noteId)).events.map((e) => e.action).sort();

describe("POST /notes/:id/resolve", () => {
  it("checks a task done and reopens it", async () => {
    await seed("n_task", { kind: "task", dueAt: Date.now() - 1000 });

    expect((await changed("/notes/n_task/resolve", { action: "done" })).done).not.toBeNull();
    expect((await read(briefResult, "/brief")).overdue).toEqual([]);
    expect((await changed("/notes/n_task/resolve", { action: "reopen" })).done).toBeNull();
    await refused(post("/notes/n_task/resolve", { action: "deprecate" }), 400, "invalid");
  });
});

describe("inbox triage", () => {
  it("files a note into the container the classifier suggested", async () => {
    await seedContainer("c_move", { name: "Move" });
    await seed("n_note", { suggestion: { type: "existing", containerId: "c_move" } });
    expect((await inbox())[0]!.suggested).toEqual({ id: "c_move", name: "Move" });

    expect(await changed("/notes/n_note/accept-suggestion")).toMatchObject({ container: "Move", suggested: null });
    expect(await inbox()).toEqual([]);
    await refused(post("/notes/n_note/accept-suggestion"), 400, "invalid");
  });

  it("creates the suggested container when it does not exist yet", async () => {
    await seed("n_note", { suggestion: { type: "new", container: { kind: "resource", name: "Recipes", description: "Food", outcome: "" } } });
    expect((await inbox())[0]!.suggested).toEqual({ new: true, kind: "resource", name: "Recipes" });

    expect(await changed("/notes/n_note/accept-suggestion")).toMatchObject({ container: "Recipes", suggested: null });
    expect((await read(containerList, "/containers")).containers).toMatchObject([{ name: "Recipes", kind: "resource", noteCount: 1 }]);
  });

  it("moves a note to another container and workspace, and back to the inbox", async () => {
    await seedContainer("c_move", { name: "Move" });
    await seedContainer("c_work", { name: "Roadmap", workspaceId: "ws_work" });
    await seed("n_note");

    expect(await changed("/notes/n_note/move", { container: "c_move" })).toMatchObject({ workspace: "personal", container: "Move" });
    expect(await changed("/notes/n_note/move", { workspace: "work", container: "c_work" })).toMatchObject({ workspace: "work", container: "Roadmap" });
    expect(await changed("/notes/n_note/move", { container: null })).toMatchObject({ workspace: "work", container: null });
    await refused(post("/notes/n_note/move", { container: "c_move" }), 404, "not_found");
    await refused(post("/notes/n_note/move", {}), 400, "invalid");
  });

  it("trashes and restores a note, and a repeat changes nothing", async () => {
    await seed("n_note");

    for (let attempt = 0; attempt < 2; attempt++) await changed("/notes/n_note/trash");
    expect(await inbox()).toEqual([]);
    expect((await read(noteDetail, "/notes/n_note")).note.trashed).toBe(true);
    for (let attempt = 0; attempt < 2; attempt++) await changed("/notes/n_note/restore");
    expect((await inbox()).map((n) => n.id)).toEqual(["n_note"]);
    expect(await events("n_note")).toEqual(["restored", "trashed"]);
  });

  it("refuses a note or a move target outside the token's workspaces", async () => {
    await seedContainer("c_work", { name: "Roadmap", workspaceId: "ws_work" });
    await seed("n_private", { suggestion: { type: "new", container: { kind: "area", name: "Home", description: "", outcome: "" } } });
    await seed("n_work", { workspaceId: "ws_work" });

    for (const action of ["accept-suggestion", "trash", "restore"]) await refused(post(`/notes/n_private/${action}`, undefined, workToken), 403, "forbidden");
    await refused(post("/notes/n_private/resolve", { action: "done" }, workToken), 403, "forbidden");
    await refused(post("/notes/n_private/move", { workspace: "work", container: null }, workToken), 403, "forbidden");
    await refused(post("/notes/n_work/move", { workspace: "personal", container: null }, workToken), 403, "forbidden");
    expect((await inbox()).map((n) => [n.id, n.workspace]).sort()).toEqual([
      ["n_private", "personal"],
      ["n_work", "work"],
    ]);
    expect((await read(containerList, "/containers")).containers.map((c) => c.name)).toEqual(["Roadmap"]);
  });
});
