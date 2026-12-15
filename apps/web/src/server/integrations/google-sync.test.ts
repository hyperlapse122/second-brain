import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveSource } from "../../shared/drive.ts";
import type { Integration } from "../db/schema.ts";
import { SigninRequiredError } from "./google-auth.ts";
import type { MirrorItem } from "./mirror.ts";
import type { SyncContext } from "./types.ts";

const ai = vi.hoisted(() => ({ toMarkdown: async (files: Array<{ name: string }>) => files.map((f) => ({ name: f.name, format: "markdown", data: `# ${f.name}\n\n| item | cost |\n| --- | --- |\n| tools | 10 |` })) }));
vi.mock("cloudflare:workers", () => ({ env: { AI: ai, GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", ENCRYPTION_KEY: "k" } }));
vi.mock("../domain/notes.ts", () => ({ MAX_CONTENT_CHARS: 100_000 }));

const { provider } = await import("./google.ts");

const fixture = <T>(name: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/drive/${name}.json`, import.meta.url), "utf8")) as T;
type Json = Record<string, unknown>;

/** An export Drive refuses for this one file, not for the whole run. */
const FAILS = "__fails__";
const NOW = Date.parse("2026-12-02T00:00:00Z");
const TEAM = "team-folder-00001";
const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: NOW + 3_600_000 * 24 * 365, scope: "x" } });

/** The notes a row holds, as a mirror writes them: an in-memory stand-in with the real mirror's rules for versions, touch, and sweep. */
function fakeMirror() {
  const notes = new Map<string, MirrorItem & { checkedAt: number }>();
  return {
    notes,
    version: async (id: string) => notes.get(id)?.version ?? null,
    touch: async (id: string, now: number) => void (notes.has(id) && (notes.get(id)!.checkedAt = now)),
    upsert: async (item: MirrorItem, now: number) => {
      const had = notes.has(item.externalId);
      if (notes.get(item.externalId)?.version === item.version) return "unchanged";
      notes.set(item.externalId, { ...item, checkedAt: now });
      return had ? "updated" : "created";
    },
    remove: async (id: string) => notes.delete(id),
    sweepUnseen: async (since: number) => {
      const stale = [...notes].filter(([, n]) => n.checkedAt < since).map(([id]) => id);
      for (const id of stale) notes.delete(id);
      return stale.length;
    },
  };
}

/** A Drive that answers from recorded JSON, and counts what it was asked to read. */
function drive(pages: { files?: Record<string, Json>; changes?: Record<string, Json>; exports?: Record<string, string> }) {
  const reads: string[] = [];
  const parents = fixture<Record<string, Json>>("folder-parents");
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const q = url.searchParams;
    if (url.host === "oauth2.googleapis.com") return Response.json(fixture("token-invalid-grant"), { status: 400 });
    if (url.pathname === "/drive/v3/changes/startPageToken") return Response.json(fixture("start-page-token"));
    if (url.pathname === "/drive/v3/files") {
      const page = structuredClone(pages.files?.[q.get("pageToken") ?? ""]) as { files: Array<{ sharedWithMeTime?: string }> };
      // Drive applies the query server-side; only the one narrowing the sync relies on is reproduced.
      if (q.get("q")?.includes("sharedWithMe = true")) page.files = page.files.filter((f) => f.sharedWithMeTime);
      return Response.json(page);
    }
    if (url.pathname === "/drive/v3/changes") {
      const page = pages.changes?.[q.get("pageToken")!];
      return page ? Response.json(page) : Response.json({ error: { code: 400, errors: [{ reason: "invalid" }] } }, { status: 400 });
    }
    const exported = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(url.pathname);
    if (exported) {
      reads.push(exported[1]!);
      const body = pages.exports?.[exported[1]!];
      return body === FAILS ? Response.json({ error: { code: 400, errors: [{ reason: "badRequest" }] } }, { status: 400 }) : new Response(body ?? "");
    }
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (one && q.get("alt") === "media") {
      reads.push(one[1]!);
      return new Response(new Uint8Array([37, 80, 68, 70]));
    }
    if (one && parents[one[1]!]) return Response.json(parents[one[1]!]);
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { reads, fetchMock };
}

function context(store: { cursor: Record<string, unknown> }, mirror: ReturnType<typeof fakeMirror>, sources: DriveSource[], now = NOW, login = secret): SyncContext {
  return {
    integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
    secret: login,
    config: { sources },
    cursor: store.cursor,
    mirror: mirror as never,
    now,
    patchSecret: async (change) => change(login),
    saveCursor: async (cursor) => void (store.cursor = cursor),
  };
}

const listing = () => ({ "": fixture<Json>("files-page-1"), "files-p2": fixture<Json>("files-page-2") });
const noChanges = { "100": { changes: [], newStartPageToken: "100" } };
const exports = { "doc-roadmap-0000": "# Roadmap\n\nShip it.", "slides-kickoff-00": "Kickoff slides", "sheet-budget-0000": "xlsx-bytes" };

async function run(store: { cursor: Record<string, unknown> }, mirror: ReturnType<typeof fakeMirror>, sources: DriveSource[], now?: number) {
  const outcome = await provider.sync(context(store, mirror, sources, now));
  store.cursor = outcome.cursor;
  return outcome;
}

const titles = (mirror: ReturnType<typeof fakeMirror>) => [...mirror.notes.values()].map((n) => n.title).sort();
const SOURCES: DriveSource[] = [{ kind: "shared" }, { kind: "folder", id: TEAM }];
const IMPORTED = ["Budget", "Kickoff", "Roadmap", "contract.pdf"];

afterEach(() => vi.unstubAllGlobals());

/** A mirror that has finished the first import of the recorded listing, and the change feed from there. */
async function imported(changes: Record<string, Json>) {
  const feed: Record<string, Json> = { ...noChanges };
  const served = { ...exports };
  const state = drive({ files: listing(), changes: feed, exports: served });
  const mirror = fakeMirror();
  const store = { cursor: {} as Record<string, unknown> };
  await run(store, mirror, SOURCES);
  Object.assign(feed, changes);
  state.reads.length = 0;
  return { mirror, store, served, ...state };
}

describe("the first run", () => {
  it("imports what the selectors match, reads each kind of file its own way, and moves on to following changes", async () => {
    const { reads } = drive({ files: listing(), changes: noChanges, exports });
    const mirror = fakeMirror();
    const store = { cursor: {} as Record<string, unknown> };

    const outcome = await run(store, mirror, SOURCES);

    expect(outcome).toMatchObject({ created: 4, updated: 0, removed: 0 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(reads.sort()).toEqual(["doc-roadmap-0000", "pdf-contract-0000", "sheet-budget-0000", "slides-kickoff-00"]);
    expect(store.cursor).toEqual({ phase: "changes", pageToken: "100" });
    const roadmap = mirror.notes.get("doc-roadmap-0000")!;
    expect(roadmap).toMatchObject({ kind: "reference", tags: ["drive", "drive:doc"], externalUrl: "https://docs.google.com/document/d/doc-roadmap-0000/edit" });
    expect(roadmap.content).toContain("Ship it.");
    expect(roadmap.content).toContain("소유자: Kim Minji");
    expect(mirror.notes.get("sheet-budget-0000")!.content).toContain("| tools | 10 |");
    expect(mirror.notes.get("pdf-contract-0000")!.tags).toEqual(["drive", "drive:file"]);
  });

  it("reads only so many files per run and finishes the import on the next", async () => {
    const files = Array.from({ length: 12 }, (_, i) => ({ id: `shared-doc-${String(i).padStart(4, "0")}`, name: `Doc ${i}`, mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-12-01T09:00:00.000Z", sharedWithMeTime: "2026-11-20T00:00:00.000Z", ownedByMe: false }));
    drive({ files: { "": { files } }, changes: noChanges, exports: {} });
    const mirror = fakeMirror();
    const store = { cursor: {} as Record<string, unknown> };

    expect(await run(store, mirror, [{ kind: "shared" }])).toMatchObject({ created: 10 });
    expect(store.cursor).toMatchObject({ phase: "import", startPageToken: "100" });
    expect(await run(store, mirror, [{ kind: "shared" }], NOW + 1000)).toMatchObject({ created: 2 });
    expect(mirror.notes.size).toBe(12);
    expect(store.cursor).toEqual({ phase: "changes", pageToken: "100" });
  });
});

describe("following changes", () => {
  it("updates a changed file's note in place, with its new name, and ignores files no selector matches", async () => {
    const { mirror, store, reads, served } = await imported({ "100": fixture<Json>("changes-edited") });
    const before = mirror.notes.size;
    served["doc-roadmap-0000"] = "# Roadmap 2027\n\nShip it twice.";

    expect(await run(store, mirror, SOURCES, NOW + 1000)).toMatchObject({ created: 0, updated: 1, removed: 0 });

    expect(mirror.notes.size).toBe(before);
    expect(mirror.notes.get("doc-roadmap-0000")).toMatchObject({ title: "Roadmap 2027", version: "2026-12-02T09:00:00.000Z|Roadmap 2027" });
    expect(mirror.notes.get("doc-roadmap-0000")!.content).toContain("Ship it twice.");
    expect(mirror.notes.has("mine-private-0000")).toBe(false);
    expect(reads).toEqual(["doc-roadmap-0000"]);
    expect(store.cursor).toEqual({ phase: "changes", pageToken: "101" });
  });

  it("removes the notes of a file that was deleted, unshared, or trashed", async () => {
    const { mirror, store } = await imported({ "100": fixture<Json>("changes-gone") });
    expect(await run(store, mirror, SOURCES, NOW + 1000)).toMatchObject({ removed: 2 });
    expect(titles(mirror)).toEqual(["Roadmap", "contract.pdf"]);
    expect(store.cursor).toEqual({ phase: "changes", pageToken: "102" });
  });

  it("removes the note of a file moved out of the selected folder", async () => {
    const { mirror, store } = await imported({ "100": fixture<Json>("changes-moved-out") });
    expect(await run(store, mirror, SOURCES, NOW + 1000)).toMatchObject({ removed: 1 });
    expect(mirror.notes.has("pdf-contract-0000")).toBe(false);
    expect(titles(mirror)).toEqual(["Budget", "Kickoff", "Roadmap"]);
  });

  it("lists everything again when Drive no longer knows the saved page token", async () => {
    const { mirror, store } = await imported({});
    store.cursor = { phase: "changes", pageToken: "expired" };
    expect((await run(store, mirror, SOURCES, NOW + 1000)).cursor).toEqual({});
    expect(titles(mirror)).toEqual(IMPORTED);
  });
});

describe("changing the selectors", () => {
  it("re-imports without reading unchanged files and sweeps what is no longer selected", async () => {
    const { mirror, store, reads } = await imported({});
    store.cursor = {};

    const outcome = await run(store, mirror, [{ kind: "shared" }], NOW + 60_000);

    expect(outcome).toMatchObject({ created: 0, updated: 0, removed: 2 });
    expect(reads).toEqual([]);
    expect(titles(mirror)).toEqual(["Budget", "Roadmap"]);
    expect(store.cursor).toEqual({ phase: "changes", pageToken: "100" });
  });

  it("keeps the note of a still-listed file whose read failed during the re-import", async () => {
    const { mirror, store, served } = await imported({});
    store.cursor = {};
    const page = fixture<{ files: Array<{ id: string; modifiedTime: string }> }>("files-page-1");
    page.files.find((f) => f.id === "doc-roadmap-0000")!.modifiedTime = "2026-12-03T09:00:00.000Z";
    drive({ files: { ...listing(), "": page }, changes: noChanges, exports: { ...served, "doc-roadmap-0000": FAILS } });

    const outcome = await run(store, mirror, SOURCES, NOW + 60_000);

    expect(outcome).toMatchObject({ removed: 0 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(store.cursor).toEqual({ phase: "changes", pageToken: "100" });
  });
});

describe("a lost sign-in", () => {
  it("asks the owner to sign in again when Google refuses the refresh token", async () => {
    drive({ files: listing(), changes: noChanges, exports });
    const expired = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: 0, scope: "x" } });
    const store = { cursor: {} as Record<string, unknown> };

    const failed = await provider.sync(context(store, fakeMirror(), SOURCES, NOW, expired)).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(SigninRequiredError);
    expect((failed as Error).message).toContain("invalid_grant");
  });
});
