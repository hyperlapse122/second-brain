import { apiError, briefResult, captureResult, containerList, MAX_CAPTURE_FILE_BYTES, noteDetail, notePage, noteRow, recallResult, workspaceList } from "@h82/brain-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { INTEGRATION_NOTE_SOURCES } from "../../shared/enums.ts";
import { containers, notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown, toMarkdown: vi.fn() }));
vi.mock("cloudflare:workers", () => ({
  env: { APP_ORIGIN: "https://brain.example", AI: { run: async () => Promise.reject(new Error("no model in tests")), toMarkdown: state.toMarkdown } },
  waitUntil: () => undefined,
}));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("../domain/enrich.ts", () => ({ enrichNote: async () => {} }));
vi.mock("../domain/vectors.ts", () => ({ deleteNoteVectors: async () => {}, searchVectors: async () => [] }));

const { handleRest } = await import("./handler.ts");
const { ownerAccess } = await import("../domain/access.ts");
const { createToken } = await import("../domain/tokens.ts");
const { noteHistory } = await import("../domain/history.ts");
const { updateNote } = await import("../domain/notes.ts");

const owner = ownerAccess("web");
let db: ReturnType<typeof testDb>["db"];
/** A token for every workspace, defaulting to Personal. */
let token: string;
/** A token that only reaches Work. */
let workToken: string;

const converted = (markdown: string) => async (files: Array<{ name: string }>) => files.map((f) => ({ name: f.name, format: "markdown", data: markdown }));
const conversionError = async (files: Array<{ name: string }>) => files.map((f) => ({ name: f.name, format: "error", error: "boom" }));

beforeEach(async () => {
  state.toMarkdown.mockReset().mockImplementation(converted("# Converted"));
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

async function capture(body: object, as?: string) {
  const { status, body: answer } = await post("/capture", body, as);
  expect(status, JSON.stringify(answer)).toBeLessThan(300);
  return { status, id: captureResult.parse(answer).id };
}

const allNotes = async () => (await read(notePage, "/notes?limit=100")).notes;
const KEY = "0b9f6a0e-5a52-4a53-9d0c-0f6a3d6a7c11";

describe("POST /capture with once", () => {
  const once = { key: KEY, at: "2026-01-02T03:04:05.000Z" };

  it("makes one note per key, dated when the user captured it", async () => {
    const first = await capture({ content: "milk", once });
    expect(first).toEqual({ status: 201, id: expect.stringMatching(/^n_[0-9a-z]{22}$/) });
    expect((await read(noteDetail, `/notes/${first.id}`)).note).toMatchObject({ created: once.at, source: "api" });

    const later = { key: KEY.toUpperCase(), at: "2026-03-04T05:06:07.000Z" };
    expect(await capture({ content: "bread", once: later })).toEqual({ status: 200, id: first.id });
    expect((await allNotes()).map((n) => [n.content, n.created])).toEqual([["milk", once.at]]);
    expect(await events(first.id)).toEqual(["created"]);
  });

  it("makes one note when the same key arrives twice at once", async () => {
    const [a, b] = await Promise.all([capture({ content: "milk", once }), capture({ content: "milk", once })]);

    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.id).toBe(b.id);
    expect(await allNotes()).toHaveLength(1);
    expect(await events(a.id)).toEqual(["created"]);
  });

  it("leaves a note that was edited or trashed since as it is", async () => {
    const { id } = await capture({ content: "milk", once });
    await updateNote(owner, id, { content: "oat milk" });
    await changed(`/notes/${id}/trash`);

    expect(await capture({ content: "milk", once })).toEqual({ status: 200, id });
    expect((await read(noteDetail, `/notes/${id}`)).note).toMatchObject({ content: "oat milk", trashed: true });
  });

  it("does not show a note in a workspace the token cannot read", async () => {
    const { id } = await capture({ content: "private", once });

    const answer = await post("/capture", { content: "guess", once }, workToken);

    await refused(Promise.resolve(answer), 403, "forbidden");
    expect(JSON.stringify(answer.body)).not.toContain(id);
  });

  it("refuses a capture dated more than five minutes ahead", async () => {
    const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
    await refused(post("/capture", { content: "early", once: { key: KEY, at: at(6) } }), 400, "invalid");
    expect(await allNotes()).toEqual([]);
    expect((await capture({ content: "close enough", once: { key: KEY, at: at(4) } })).status).toBe(201);
  });

  it("takes a time with an offset, and refuses one before 1970, which a page cursor cannot hold", async () => {
    const { id } = await capture({ content: "milk", once: { key: KEY, at: "2026-01-02T12:04:05+09:00" } });
    expect((await read(noteDetail, `/notes/${id}`)).note.created).toBe(once.at);
    await refused(post("/capture", { content: "old", once: { key: crypto.randomUUID(), at: "1969-12-31T23:59:59Z" } }), 400, "invalid");
  });

  it("captures without once as before, and never as the dashboard", async () => {
    const first = await capture({ content: "milk", source: "web" });
    const second = await capture({ content: "milk", source: "mobile" });

    expect([first.status, second.status]).toEqual([201, 201]);
    expect((await allNotes()).map((n) => n.source).sort()).toEqual(["api", "mobile"]);
  });
});

const file = (content: string | Uint8Array<ArrayBuffer> = "hello", name = "memo.txt", type = "text/plain") => new File([content], name, { type });

function upload(meta: object | undefined, files: File[] = [file()], as?: string) {
  const form = new FormData();
  if (meta) form.append("meta", JSON.stringify(meta));
  for (const f of files) form.append("file", f);
  return call("/capture/file", { method: "POST", body: form, ...(as ? { as } : {}) });
}

async function uploaded(meta: object | undefined, files?: File[], as?: string) {
  const { status, body } = await upload(meta, files, as);
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return { status, id: captureResult.parse(body).id };
}

const stored = async (id: string) => (await read(noteDetail, `/notes/${id}`)).note;
const pdf = () => file("%PDF-1.7", "lease.pdf", "application/pdf");

describe("POST /capture/file", () => {
  const once = { key: KEY, at: "2026-01-02T03:04:05.000Z" };

  it("saves the user's words, the file name, and the file's text", async () => {
    const { status, id } = await uploaded({ content: "from the meeting", title: "Memo", workspace: "work", source: "mobile" });

    expect(status).toBe(201);
    expect(await stored(id)).toMatchObject({ title: "Memo", workspace: "work", container: null, source: "mobile", content: "from the meeting\n\nmemo.txt\n\nhello" });
  });

  it("saves what a document converts to, with no meta at all", async () => {
    const { id } = await uploaded(undefined, [pdf()]);

    expect(await stored(id)).toMatchObject({ source: "api", workspace: "personal", content: "lease.pdf\n\n# Converted" });
  });

  it("cuts long text to what a note holds and says so", async () => {
    const { id } = await uploaded(undefined, [file("가".repeat(150_000))]);

    const { content } = await stored(id);
    expect(content).toHaveLength(100_000);
    expect(content.endsWith("[너무 길어서 뒷부분은 저장하지 않았어요]")).toBe(true);
  });

  it("takes the file's name from meta over the percent-encoded one on the part", async () => {
    const { id } = await uploaded({ name: "계약서 (1).txt" }, [file("hello", encodeURIComponent("계약서 (1).txt"))]);

    expect((await stored(id)).content).toBe("계약서 (1).txt\n\nhello");
  });

  it("reads Korean text saved as CP949 or UTF-16", async () => {
    const cp949 = await uploaded(undefined, [file(new Uint8Array([0xc7, 0xd1, 0xb1, 0xdb]))]);
    const littleEndian = await uploaded(undefined, [file(new Uint8Array([0xff, 0xfe, 0x5c, 0xd5, 0x00, 0xae]))]);
    const bigEndian = await uploaded(undefined, [file(new Uint8Array([0xfe, 0xff, 0xd5, 0x5c, 0xae, 0x00]))]);

    for (const { id } of [cp949, littleEndian, bigEndian]) expect((await stored(id)).content).toBe("memo.txt\n\n한글");
  });

  it("does not let a token claim the dashboard or an integration as the source", async () => {
    for (const source of ["web", ...INTEGRATION_NOTE_SOURCES]) {
      expect((await stored((await uploaded({ source })).id)).source).toBe("api");
      expect((await stored((await capture({ content: "x", source })).id)).source).toBe("api");
    }
  });

  it("refuses a file it cannot read for good, and a converter that does not answer for now", async () => {
    await refused(upload({ once }, [file("PK", "photos.zip", "application/zip")]), 415, "unsupported");
    state.toMarkdown.mockImplementation(conversionError);
    await refused(upload({ once }, [pdf()]), 415, "unsupported");
    state.toMarkdown.mockRejectedValue(new Error("service down"));
    await refused(upload({ once }, [pdf()]), 503, "unavailable");
    for (const error of ["3040: Capacity temporarily exceeded, please try again.", "3007: Request timeout", "3036: You have used up your daily free allocation"]) {
      state.toMarkdown.mockImplementation(async (files: Array<{ name: string }>) => files.map(({ name }) => ({ name, format: "error", error })));
      await refused(upload({ once }, [pdf()]), 503, "unavailable");
    }
    expect(await allNotes()).toEqual([]);

    state.toMarkdown.mockImplementation(converted("text at last"));
    expect((await uploaded({ once }, [pdf()])).status).toBe(201);
  });

  it("answers a repeat from the note it made, without converting again", async () => {
    const { id } = await uploaded({ once }, [pdf()]);
    state.toMarkdown.mockClear().mockImplementation(conversionError);

    expect(await uploaded({ once }, [pdf()])).toEqual({ status: 200, id });
    expect(state.toMarkdown).not.toHaveBeenCalled();
    expect(await allNotes()).toHaveLength(1);
  });

  it("makes one note when the background upload and the retry arrive together", async () => {
    const [a, b] = await Promise.all([uploaded({ once }, [pdf()]), uploaded({ once }, [pdf()])]);

    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.id).toBe(b.id);
    expect(await allNotes()).toHaveLength(1);
    expect(await events(a.id)).toEqual(["created"]);
  });

  it("finds the same note when the retry uses a newer token, and writes nothing for a dead one", async () => {
    const { id } = await uploaded({ once });
    const renewed = (await createToken(owner, { name: "phone again", workspaces: null })).plaintext;

    await refused(upload({ once: { ...once, key: crypto.randomUUID() } }, [file()], "sb_expired"), 401, "unauthorized");
    expect(await uploaded({ once }, [file()], renewed)).toEqual({ status: 200, id });
    expect(await allNotes()).toHaveLength(1);
  });

  it("refuses a file or a body over the size limit", async () => {
    const big = (bytes: number) => file(new Uint8Array(bytes).fill(97), "big.txt");
    await refused(upload(undefined, [big(MAX_CAPTURE_FILE_BYTES + 1)]), 413, "too_large");
    await refused(upload(undefined, [big(MAX_CAPTURE_FILE_BYTES + 1_000_000)]), 413, "too_large");
    await refused(call("/capture/file", { method: "POST", body: "x", headers: { "Content-Type": "multipart/form-data; boundary=b", "Content-Length": "999999999" } }), 413, "too_large");
    expect(await allNotes()).toEqual([]);
    expect((await uploaded(undefined, [big(MAX_CAPTURE_FILE_BYTES)])).status).toBe(201);
  });

  it("reads a refused upload to its end, so the client gets the status and not a broken connection", async () => {
    for (const [status, as, chunks] of [
      [401, "sb_expired", 3],
      [413, token, 12],
    ] as const) {
      let sent = 0;
      let finished = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent++ < chunks) controller.enqueue(new Uint8Array(1_000_000));
          else {
            finished = true;
            controller.close();
          }
        },
      });
      const init = { method: "POST", body, duplex: "half", as, headers: { "Content-Type": "multipart/form-data; boundary=b" } };
      expect((await call("/capture/file", init as RequestInit)).status).toBe(status);
      expect(finished, `status ${status}`).toBe(true);
    }
  });

  it("refuses anything but one file beside a meta object", async () => {
    await refused(upload({}, []), 400, "invalid");
    await refused(upload({}, [file(), file()]), 400, "invalid");
    await refused(upload({ once: { key: "not-a-uuid", at: once.at } }), 400, "invalid");
    await refused(call("/capture/file", { method: "POST", body: JSON.stringify({ content: "x" }) }), 400, "invalid");
    expect(await allNotes()).toEqual([]);
  });
});
