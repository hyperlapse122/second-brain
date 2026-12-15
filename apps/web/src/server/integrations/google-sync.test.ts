import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveSource } from "../../shared/drive.ts";
import type { Integration } from "../db/schema.ts";
import type { MirrorItem } from "./mirror.ts";
import { SigninRequiredError } from "./oauth.ts";
import { IDS_PER_QUERY } from "./types.ts";

const ai = vi.hoisted(() => ({ toMarkdown: async (files: Array<{ name: string }>) => files.map((f) => ({ name: f.name, format: "markdown", data: `# ${f.name}\n\n| item | cost |\n| --- | --- |\n| tools | 10 |` })) }));
const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { AI: ai, GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", ENCRYPTION_KEY: "k" }, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => database.current }));
vi.mock("../domain/enrich.ts", () => ({ enrichNote: async () => undefined }));

const { fingerprintOf, provider, syncDrive, versionOf } = await import("./google.ts");
const { Mirror } = await import("./mirror.ts");
const { queriesSpent, withQueryBudget } = await import("../db/query-budget.ts");
const { integrations, workspaces } = await import("../db/schema.ts");
const { testDb } = await import("../db/test-sqlite.ts");
const { QUERIES } = await import("./query-cost.ts");
const { Selector } = await import("./google-selector.ts");
const { DriveError } = await import("./google-drive.ts");
const { NetworkError } = await import("./oauth.ts");
type DriveContext = import("./google.ts").DriveContext;
type DriveMirror = import("./google.ts").DriveMirror;

const fixture = <T>(name: string) => JSON.parse(readFileSync(new URL(`./__fixtures__/drive/${name}.json`, import.meta.url), "utf8")) as T;
type Json = Record<string, unknown>;

/** An export Drive refuses for this one file, not for the whole run. */
const FAILS = "__fails__";
/** An export the network drops, which says nothing about the file. */
const OFFLINE = "__offline__";
const TIMES_OUT = "__times_out__";
/** An export whose body stream dies half-way with a plain error. */
const BODY_BREAKS = "__body_breaks__";
/** An export Drive answers with a rate limit. */
const THROTTLED = "__throttled__";
/** Drive answers the read with its daily quota error, a 403. */
const DAILY_LIMIT = "__daily_limit__";
const DAY = 86_400_000;
/** The time of the nth change of a test feed, one second apart. */
const at = (n: number) => new Date(Date.parse("2026-12-02T11:00:00Z") + n * 1000).toISOString();
const NOW = Date.parse("2026-12-02T00:00:00Z");
const TEAM = "team-folder-00001";
const SUB = "team-sub-folder-1";
const SHARED_DRIVE = "some-shared-drive-1";
const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: NOW + 3_600_000 * 24 * 365, scope: "x" } });

const failure = (status: number, reason: string, location?: string) => ({ __failure__: { error: { code: status, errors: [{ reason, ...(location ? { location, locationType: "parameter" } : {}) }] } }, status });
const isFailure = (page: unknown): page is ReturnType<typeof failure> => typeof page === "object" && page !== null && "__failure__" in page;

type Stored = MirrorItem & { checkedAt: number };

/** The notes a row holds, as a mirror writes them: an in-memory stand-in with the real mirror's rules for versions, touch, and unseen items. */
function fakeMirror() {
  const notes = new Map<string, Stored>();
  const calls = { versions: 0, touch: 0, remove: 0, failed: 0 };
  const mirror: DriveMirror = {
    versions: async (ids) => {
      calls.versions += Math.ceil(ids.length / IDS_PER_QUERY);
      return new Map(ids.flatMap((id) => (notes.has(id) ? [[id, notes.get(id)!.version] as const] : [])));
    },
    touch: async (ids, now = Date.now()) => {
      calls.touch += Math.ceil(ids.length / IDS_PER_QUERY);
      for (const id of ids) if (notes.has(id)) notes.get(id)!.checkedAt = now;
    },
    versionsStartingWith: async (prefix, limit) => {
      calls.failed++;
      return new Map(
        [...notes]
          .filter(([, n]) => n.version.startsWith(prefix))
          .sort(([, a], [, b]) => a.checkedAt - b.checkedAt)
          .slice(0, limit)
          .map(([id, n]) => [id, n.version]),
      );
    },
    setVersion: async (id, version, now = Date.now()) => {
      const note = notes.get(id);
      if (note) notes.set(id, { ...note, version, checkedAt: now });
    },
    upsert: async (item, now = Date.now()) => {
      const had = notes.has(item.externalId);
      if (notes.get(item.externalId)?.version === item.version) return "unchanged";
      notes.set(item.externalId, { ...item, checkedAt: now });
      return had ? "updated" : "created";
    },
    remove: async (id) => {
      calls.remove++;
      return notes.delete(id);
    },
    unseenSince: async (since, limit) =>
      [...notes]
        .filter(([, n]) => n.checkedAt < since)
        .map(([id]) => id)
        .slice(0, limit),
  };
  return { ...mirror, notes, calls };
}
type FakeMirror = ReturnType<typeof fakeMirror>;

type FieldTree = { [name: string]: FieldTree | null };

/** `a,b(c,d)` as the tree Drive's `fields` parameter names. */
function parseFields(mask: string): FieldTree {
  const tree: FieldTree = {};
  let depth = 0;
  let start = 0;
  const parts: string[] = [];
  for (let i = 0; i <= mask.length; i++) {
    const ch = mask[i];
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if ((ch === "," && depth === 0) || i === mask.length) {
      parts.push(mask.slice(start, i));
      start = i + 1;
    }
  }
  for (const part of parts) {
    const open = part.indexOf("(");
    if (open === -1) tree[part] = null;
    else tree[part.slice(0, open)] = parseFields(part.slice(open + 1, -1));
  }
  return tree;
}

function pick(value: unknown, tree: FieldTree | null): unknown {
  if (tree === null) return value;
  if (Array.isArray(value)) return value.map((item) => pick(item, tree));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(Object.entries(tree).flatMap(([name, sub]) => (name in value ? [[name, pick((value as Json)[name], sub)]] : [])));
}

/** What Drive answers when a request names `fields`: only those, so a field the code forgot to ask for never reaches it. */
const partial = (body: unknown, fields: string | null): unknown => (fields ? pick(body, parseFields(fields)) : body);

/** What Drive holds: files and folders by id, answered the way files.list and files.get answer. */
interface World {
  files: Map<string, Json>;
  /** Files Drive has but does not list, as a flaky listing would leave out. */
  hidden: Set<string>;
  /** The most files one listing page carries, whatever page size is asked. */
  pageLimit: number;
  /** Drive no longer accepts any page token. */
  rejectPageTokens: boolean;
  /** Every files.list answers with this failure. */
  listFailure?: ReturnType<typeof failure>;
  /** Shared drives the owner can open folders of without being a member: their corpus answers 404, their folders list under `user`. */
  outsiderOf: Set<string>;
  /** What a shared drive's corpus answers an outsider, and the 403 reason it gives. */
  outsiderStatus: 403 | 404;
  outsiderReason?: string;
}

function newWorld(): World {
  const files = new Map<string, Json>();
  const seed = [...fixture<{ files: Json[] }>("files-page-1").files, ...fixture<{ files: Json[] }>("files-page-2").files, ...fixture<Json[]>("folders")];
  for (const file of seed) files.set(file.id as string, file);
  return { files, hidden: new Set(), pageLimit: 1000, rejectPageTokens: false, outsiderOf: new Set(), outsiderStatus: 404 };
}

const DOC = "application/vnd.google-apps.document";
const addFile = (world: World, file: Json) => void world.files.set(file.id as string, { mimeType: DOC, modifiedTime: "2026-12-01T09:00:00.000Z", parents: [], ownedByMe: true, trashed: false, name: file.id, ...file });
const sharedDoc = (id: string, extra: Json = {}) => ({ id, name: `Doc ${id}`, sharedWithMeTime: "2026-11-20T00:00:00.000Z", ownedByMe: false, ...extra });

interface Pages {
  changes?: Record<string, Json | ReturnType<typeof failure>>;
  exports?: Record<string, string>;
  /** The network drops the call to the token endpoint, or to files.list. */
  offline?: "token" | "list";
}

interface Listing {
  q: string;
  corpora: string | null;
  driveId: string | null;
  pageToken: string | null;
}

/** A Drive that answers from a world and recorded change pages, and keeps count of what it was asked. */
function drive(pages: Pages, world = newWorld()) {
  const reads: string[] = [];
  const listings: Listing[] = [];
  const lookups: string[] = [];
  const calls = { startPageToken: 0 };
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const q = url.searchParams;
    if (url.host === "oauth2.googleapis.com" && pages.offline === "token") throw new TypeError("fetch failed");
    if (url.host === "oauth2.googleapis.com") return Response.json(fixture("token-invalid-grant"), { status: 400 });
    if (url.pathname === "/drive/v3/changes/startPageToken") {
      calls.startPageToken++;
      return Response.json(fixture("start-page-token"));
    }
    if (url.pathname === "/drive/v3/files") {
      if (pages.offline === "list") throw new TypeError("fetch failed");
      listings.push({ q: q.get("q") ?? "", corpora: q.get("corpora"), driveId: q.get("driveId"), pageToken: q.get("pageToken") });
      if (world.listFailure) return Response.json(world.listFailure.__failure__, { status: world.listFailure.status });
      if (q.get("corpora") === "drive" && world.outsiderOf.has(q.get("driveId")!)) {
        const status = world.outsiderStatus;
        return Response.json(failure(status, status === 403 ? (world.outsiderReason ?? "teamDriveMembershipRequired") : "notFound").__failure__, { status });
      }
      if (q.get("pageToken") && world.rejectPageTokens) return Response.json(failure(400, "invalid", "pageToken").__failure__, { status: 400 });
      return Response.json(partial(listPage(world, q), q.get("fields")));
    }
    if (url.pathname === "/drive/v3/changes") {
      const token = q.get("pageToken")!;
      const page = pages.changes?.[token];
      if (isFailure(page)) return Response.json(page.__failure__, { status: page.status });
      // A token Drive handed out as `newStartPageToken` is good, and nothing has changed since.
      const issued = Object.values(pages.changes ?? {}).some((p) => !isFailure(p) && p.newStartPageToken === token);
      if (!page && issued) return Response.json(partial({ changes: [], newStartPageToken: token }, q.get("fields")));
      return page ? Response.json(partial(page, q.get("fields"))) : Response.json(failure(400, "invalid", "pageToken").__failure__, { status: 400 });
    }
    const exported = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(url.pathname);
    if (exported) {
      reads.push(exported[1]!);
      const body = pages.exports?.[exported[1]!];
      if (body === OFFLINE) throw new TypeError("fetch failed");
      if (body === TIMES_OUT) throw new DOMException("The operation timed out", "TimeoutError");
      if (body === BODY_BREAKS) return new Response(new ReadableStream({ start: (c) => c.error(new TypeError("terminated")) }));
      if (body === THROTTLED) return Response.json(failure(429, "rateLimitExceeded").__failure__, { status: 429 });
      if (body === DAILY_LIMIT) return Response.json(failure(403, "dailyLimitExceeded").__failure__, { status: 403 });
      return body === FAILS ? Response.json(failure(400, "badRequest").__failure__, { status: 400 }) : new Response(body ?? "");
    }
    const one = /^\/drive\/v3\/files\/([^/]+)$/.exec(url.pathname);
    if (one && q.get("alt") === "media") {
      reads.push(one[1]!);
      return new Response(new Uint8Array([37, 80, 68, 70]));
    }
    if (one) {
      lookups.push(one[1]!);
      const file = world.files.get(one[1]!);
      return file ? Response.json(partial(file, q.get("fields"))) : Response.json(failure(404, "notFound").__failure__, { status: 404 });
    }
    return new Response("{}", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { world, reads, listings, lookups, calls, fetchMock };
}

/** One page of files.list, for the three queries the sync sends (Shared with me, a shared drive, a folder's children), oldest edit first. */
function listPage(world: World, q: URLSearchParams) {
  const query = q.get("q") ?? "";
  const parent = /'([^']+)' in parents/.exec(query)?.[1];
  const matching = [...world.files.values()]
    .filter((f) => !world.hidden.has(f.id as string))
    .filter((f) => !query.includes("trashed = false") || !f.trashed)
    .filter((f) => !query.includes("mimeType !=") || f.mimeType !== "application/vnd.google-apps.folder")
    .filter((f) => !query.includes("sharedWithMe = true") || f.sharedWithMeTime)
    .filter((f) => !parent || (f.parents as string[]).includes(parent))
    .filter((f) => q.get("corpora") !== "drive" || f.driveId === q.get("driveId"))
    // The user's own collection may miss what sits in a shared drive, which only that drive's listing shows.
    .filter((f) => q.get("corpora") === "drive" || !f.driveId || world.outsiderOf.has(f.driveId as string))
    .sort((a, b) => String(a.modifiedTime).localeCompare(String(b.modifiedTime)) || String(a.id).localeCompare(String(b.id)));
  const start = Number((q.get("pageToken") ?? "p0").slice(1));
  const size = Math.min(Number(q.get("pageSize")), world.pageLimit);
  return { files: matching.slice(start, start + size), ...(start + size < matching.length ? { nextPageToken: `p${start + size}` } : {}) };
}

interface Store {
  cursor: Record<string, unknown>;
}

function context(store: Store, mirror: DriveMirror, sources: DriveSource[], { now = NOW, login = secret, email }: { now?: number; login?: string; email?: string } = {}): DriveContext {
  return {
    integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
    secret: login,
    config: { sources, ...(email ? { email } : {}) },
    cursor: store.cursor,
    mirror,
    now,
    patchSecret: async (change) => change(login),
    saveCursor: async (cursor) => void (store.cursor = cursor),
  };
}

const noChanges: Pages["changes"] = { "100": { changes: [], newStartPageToken: "100" } };
const exports = { "doc-roadmap-0000": "# Roadmap\n\nShip it.", "slides-kickoff-00": "Kickoff slides", "sheet-budget-0000": "xlsx-bytes", "doc-moved-in-0000": "Moved in text", "doc-nested-in-0000": "Nested text" };

async function run(store: Store, mirror: DriveMirror, sources: DriveSource[], options?: Parameters<typeof context>[3]) {
  const outcome = await syncDrive(context(store, mirror, sources, options));
  store.cursor = outcome.cursor;
  return outcome;
}

const titles = (mirror: FakeMirror) => [...mirror.notes.values()].map((n) => n.title).sort();
const SOURCES: DriveSource[] = [{ kind: "shared" }, { kind: "folder", id: TEAM }];
const IMPORTED = ["Budget", "Kickoff", "Roadmap", "contract.pdf"];
const followingFrom = (pageToken: string, rescan: DriveSource[] = []) => ({ phase: "changes", pageToken, rescan, lastFullImportAt: expect.any(Number), fingerprint: expect.any(String) });
/** The files a sweep asked Drive about; the lookup that places a selected folder is not one. */
const checked = (lookups: string[]) => lookups.filter((id) => id !== TEAM);
const folderListings = (listings: Listing[]) => listings.map((l) => /'([^']+)' in parents/.exec(l.q)?.[1]);

/** A cursor Drive's sync would have saved for these selectors. */
const savedCursor = async (sources: DriveSource[], cursor: Record<string, unknown>, email?: string) => ({ ...cursor, fingerprint: await fingerprintOf({ sources, ...(email ? { email } : {}) }) });

/** Notes no selector shows, so a sweep has something to look at. */
const withStale = (mirror: FakeMirror, count: number, checkedAt = NOW - 10_000) => {
  for (let i = 0; i < count; i++) mirror.notes.set(`stale-${i}`, { externalId: `stale-${i}`, version: "v", title: `Stale ${i}`, content: "", checkedAt });
};

afterEach(() => vi.unstubAllGlobals());

/** A mirror that has finished the first import of the recorded world, and the change feed from there. */
async function imported(changes: Pages["changes"], sources = SOURCES, { before = () => undefined, after = () => undefined }: { before?: (world: World) => void; after?: (world: World) => void } = {}) {
  const feed: NonNullable<Pages["changes"]> = { ...noChanges };
  const served = { ...exports };
  const world = newWorld();
  before(world);
  const state = drive({ changes: feed, exports: served }, world);
  const mirror = fakeMirror();
  const store: Store = { cursor: {} };
  await run(store, mirror, sources);
  after(world);
  Object.assign(feed, changes);
  state.reads.length = 0;
  state.listings.length = 0;
  state.lookups.length = 0;
  return { mirror, store, served, feed, ...state };
}

describe("the first run", () => {
  it("imports what the selectors match, reads each kind of file its own way, and moves on to following changes", async () => {
    const { reads } = drive({ changes: noChanges, exports });
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    const outcome = await run(store, mirror, SOURCES);

    expect(outcome).toMatchObject({ created: 4, updated: 0, removed: 0 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(reads.sort()).toEqual(["doc-roadmap-0000", "pdf-contract-0000", "sheet-budget-0000", "slides-kickoff-00"]);
    expect(store.cursor).toEqual(followingFrom("100"));
    const roadmap = mirror.notes.get("doc-roadmap-0000")!;
    expect(roadmap).toMatchObject({ kind: "reference", tags: ["drive", "drive:doc"], externalUrl: "https://docs.google.com/document/d/doc-roadmap-0000/edit" });
    expect(roadmap.content).toContain("Ship it.");
    expect(roadmap.content).toContain("소유자: Kim Minji");
    expect(mirror.notes.get("sheet-budget-0000")!.content).toContain("| tools | 10 |");
    expect(mirror.notes.get("pdf-contract-0000")!.tags).toEqual(["drive", "drive:file"]);
  });

  it("lists Shared with me, then each selected folder and the folders found in it, and never every drive at once", async () => {
    const { listings } = drive({ changes: noChanges, exports });

    await run({ cursor: {} }, fakeMirror(), SOURCES);

    expect(listings.map((l) => [l.corpora, l.driveId, /'([^']+)' in parents/.exec(l.q)?.[1] ?? l.q.split(" and ")[0]])).toEqual([
      ["user", null, "sharedWithMe = true"],
      ["user", null, TEAM],
      ["user", null, SUB],
    ]);
    expect(listings.some((l) => l.corpora === "allDrives")).toBe(false);
  });

  it("looks up what is mirrored once per page and marks the page's files seen in one write", async () => {
    const { listings } = drive({ changes: noChanges, exports });
    const mirror = fakeMirror();

    await run({ cursor: {} }, mirror, SOURCES);

    // Three listings, two of them with files on their page: Shared with me (2) and the subfolder (3).
    expect(listings).toHaveLength(3);
    expect(mirror.calls).toMatchObject({ versions: 2, touch: 2 });
  });

  it("asks for the oldest edit first, which Drive documents as the sort that stays cheap on a large Drive", async () => {
    const state = drive({ changes: noChanges, exports });
    await run({ cursor: {} }, fakeMirror(), SOURCES);
    const orders = state.fetchMock.mock.calls.map(([input]) => new URL(String(input))).filter((u) => u.pathname === "/drive/v3/files");
    expect(orders.map((u) => u.searchParams.get("orderBy"))).toEqual(["modifiedTime", "modifiedTime", "modifiedTime"]);
  });

  it("reads only so many files per run and finishes the import on the next", async () => {
    const world = newWorld();
    world.files.clear();
    for (let i = 0; i < 12; i++) addFile(world, sharedDoc(`shared-doc-${String(i).padStart(4, "0")}`));
    drive({ changes: noChanges, exports: {} }, world);
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    expect(await run(store, mirror, [{ kind: "shared" }])).toMatchObject({ created: 10 });
    expect(store.cursor).toMatchObject({ phase: "import", startPageToken: "100", queue: [{ kind: "shared" }] });
    expect(await run(store, mirror, [{ kind: "shared" }], { now: NOW + 1000 })).toMatchObject({ created: 2 });
    expect(mirror.notes.size).toBe(12);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("works through the queue over several runs: Shared with me, a selected drive, and a folder with nested subfolders, each once", async () => {
    const world = newWorld();
    addFile(world, { id: "drive-doc-000001", driveId: SHARED_DRIVE });
    addFile(world, { id: "drive-doc-000002", driveId: SHARED_DRIVE });
    world.pageLimit = 1;
    const { listings } = drive({ changes: noChanges, exports }, world);
    const sources: DriveSource[] = [{ kind: "shared" }, { kind: "folder", id: TEAM }, { kind: "drive", id: SHARED_DRIVE }];
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    await run(store, mirror, sources);
    // Five one-file pages in: Shared with me (2), the folder (1), and two of the subfolder's three.
    expect(listings).toHaveLength(5);
    expect(store.cursor).toMatchObject({ phase: "import", queue: [{ kind: "folder", id: SUB }, { kind: "drive", id: SHARED_DRIVE }], pageToken: "p2" });

    for (let n = 1; store.cursor.phase !== "changes"; n++) {
      expect(n).toBeLessThan(5);
      await run(store, mirror, sources, { now: NOW + n * 1000 });
    }

    expect(titles(mirror)).toEqual([...IMPORTED, "drive-doc-000001", "drive-doc-000002"].sort());
    const visited = listings.map((l) => (l.corpora === "drive" ? `drive:${l.driveId}` : (/'([^']+)' in parents/.exec(l.q)?.[1] ?? "shared")));
    expect([...new Set(visited)]).toEqual(["shared", TEAM, SUB, `drive:${SHARED_DRIVE}`]);
    expect(listings.filter((l) => l.corpora === "drive").every((l) => l.q.includes("trashed = false"))).toBe(true);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("reads every page of a folder, even when its first page shows a subfolder to go into", async () => {
    const world = newWorld();
    addFile(world, { id: "team-direct-doc-1", name: "Direct", parents: [TEAM], modifiedTime: "2026-12-01T08:00:00.000Z" });
    world.pageLimit = 1;
    const { listings } = drive({ changes: noChanges, exports: { ...exports, "team-direct-doc-1": "Direct text" } }, world);
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    const sources: DriveSource[] = [{ kind: "folder", id: TEAM }];

    for (let n = 0; store.cursor.phase !== "changes"; n++) {
      expect(n).toBeLessThan(4);
      await run(store, mirror, sources, { now: NOW + n * 1000 });
    }

    expect(titles(mirror)).toEqual(["Direct", "Kickoff", "contract.pdf"]);
    expect(listings.filter((l) => l.q.includes(`'${TEAM}'`)).map((l) => l.pageToken)).toEqual([null, "p1"]);
    expect(listings.filter((l) => l.q.includes(`'${SUB}'`)).map((l) => l.pageToken)).toEqual([null, "p1", "p2"]);
  });

  it("reads the same listing again from its first page when Drive rejects the saved page token, not the whole import", async () => {
    const world = newWorld();
    world.rejectPageTokens = true;
    const { listings } = drive({ changes: noChanges, exports }, world);
    const sources: DriveSource[] = [{ kind: "shared" }];
    const store: Store = { cursor: await savedCursor(sources, { phase: "import", queue: [{ kind: "shared" }], startPageToken: "100", pageToken: "expired", startedAt: NOW }) };

    const mirror = fakeMirror();
    await run(store, mirror, sources);

    expect(listings.map((l) => l.pageToken)).toEqual(["expired", null]);
    expect(titles(mirror)).toEqual(["Budget", "Roadmap"]);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("does not take a missing Shared with me page for an empty one, so no note is swept", async () => {
    const world = newWorld();
    world.listFailure = failure(404, "notFound");
    drive({ changes: noChanges, exports }, world);
    const mirror = fakeMirror();
    withStale(mirror, 3);

    const failed = await run({ cursor: {} }, mirror, [{ kind: "shared" }]).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(DriveError);
    expect(mirror.notes.size).toBe(3);
  });

  it("drops a selected folder Drive no longer has and removes only the notes Drive confirms gone", async () => {
    const { mirror, store, world } = await imported({});
    world.files.delete("pdf-contract-0000");
    const folderGone = (q: string) => q.includes(`'${TEAM}' in parents`);
    const realFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname === "/drive/v3/files" && folderGone(url.searchParams.get("q") ?? "")) return Response.json(failure(404, "notFound").__failure__, { status: 404 });
      return realFetch(input, init);
    });
    store.cursor = {};

    const outcome = await run(store, mirror, SOURCES, { now: NOW + 60_000 });

    expect(outcome).toMatchObject({ removed: 1 });
    expect(mirror.notes.has("pdf-contract-0000")).toBe(false);
    expect(titles(mirror)).toEqual(["Budget", "Kickoff", "Roadmap"]);
    expect(store.cursor).toEqual(followingFrom("100"));
  });
});

describe("following changes", () => {
  it("updates a changed file's note in place, with its new name, and ignores files no selector matches", async () => {
    const { mirror, store, reads, served } = await imported({ "100": fixture<Json>("changes-edited") });
    const before = mirror.notes.size;
    served["doc-roadmap-0000"] = "# Roadmap 2027\n\nShip it twice.";

    expect(await run(store, mirror, SOURCES, { now: NOW + 1000 })).toMatchObject({ created: 0, updated: 1, removed: 0 });

    expect(mirror.notes.size).toBe(before);
    expect(mirror.notes.get("doc-roadmap-0000")).toMatchObject({ title: "Roadmap 2027", version: "2026-12-02T09:00:00.000Z|Roadmap 2027" });
    expect(mirror.notes.get("doc-roadmap-0000")!.content).toContain("Ship it twice.");
    expect(mirror.notes.has("mine-private-0000")).toBe(false);
    expect(reads).toEqual(["doc-roadmap-0000"]);
    expect(store.cursor).toEqual(followingFrom("101"));
  });

  it("removes the notes of a file that was deleted, unshared, or trashed", async () => {
    const { mirror, store } = await imported({ "100": fixture<Json>("changes-gone") });
    expect(await run(store, mirror, SOURCES, { now: NOW + 1000 })).toMatchObject({ removed: 2 });
    expect(titles(mirror)).toEqual(["Roadmap", "contract.pdf"]);
    expect(store.cursor).toEqual(followingFrom("102"));
  });

  it("removes the note of a file moved out of the selected folder", async () => {
    const { mirror, store } = await imported({ "100": fixture<Json>("changes-moved-out") });
    expect(await run(store, mirror, SOURCES, { now: NOW + 1000 })).toMatchObject({ removed: 1 });
    expect(mirror.notes.has("pdf-contract-0000")).toBe(false);
    expect(titles(mirror)).toEqual(["Budget", "Kickoff", "Roadmap"]);
  });

  it("looks up a whole page of unrelated changes in one query and removes nothing", async () => {
    const changes = Array.from({ length: 90 }, (_, i) => ({ changeType: "file", fileId: `unrelated-file-${i}`, removed: true, time: at(i) }));
    const { mirror, store } = await imported({ "100": { changes, newStartPageToken: "101" } });
    const before = { ...mirror.calls };

    await run(store, mirror, SOURCES, { now: NOW + 1000 });

    expect(mirror.calls.versions - before.versions).toBe(1);
    expect(mirror.calls.remove).toBe(before.remove);
  });

  it.each([
    ["a page token Drive no longer knows (404)", failure(404, "notFound")],
    ["a page token Drive no longer knows (410)", failure(410, "gone")],
    ["a page token Drive blames in a 400", failure(400, "invalid", "pageToken")],
  ])("lists everything again after %s", async (_name, rejection) => {
    const { mirror, store } = await imported({ "100": rejection });
    expect((await run(store, mirror, SOURCES, { now: NOW + 1000 })).cursor).toEqual({});
    expect(titles(mirror)).toEqual(IMPORTED);
  });

  it("does not list everything again for a 400 about something else, which would only fail again", async () => {
    const { mirror, store } = await imported({ "100": failure(400, "badRequest", "fields") });
    const before = store.cursor;

    const failed = await syncDrive(context(store, mirror, SOURCES, { now: NOW + 1000 })).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(DriveError);
    expect(store.cursor).toEqual(before);
  });
});

describe("a folder in the change feed", () => {
  const moveElsewhereIn = (world: World) => void world.files.set("elsewhere-folder-1", { ...world.files.get("elsewhere-folder-1")!, parents: [TEAM] });

  it("lists a folder moved into the selection, and the folders inside it, instead of importing everything again", async () => {
    const { mirror, store, listings, reads, calls } = await imported({ "100": fixture<Json>("changes-folder-moved-in") }, SOURCES, { after: moveElsewhereIn });
    const starts = calls.startPageToken;

    const outcome = await run(store, mirror, SOURCES, { now: NOW + 1000 });

    expect(outcome).toMatchObject({ created: 2, removed: 0 });
    expect(titles(mirror)).toEqual([...IMPORTED, "Moved in", "Nested in"].sort());
    expect(folderListings(listings)).toEqual(["elsewhere-folder-1", "elsewhere-sub-0001"]);
    expect(reads.sort()).toEqual(["doc-moved-in-0000", "doc-nested-in-0000"]);
    expect(calls.startPageToken).toBe(starts);
    expect(store.cursor).toEqual(followingFrom("106"));
  });

  it("keeps an unfinished rescan in the cursor between runs, and reads it before the feed goes on", async () => {
    const { mirror, store } = await imported({ "100": fixture<Json>("changes-folder-moved-in") }, SOURCES, {
      after: (world) => {
        moveElsewhereIn(world);
        for (let i = 0; i < 12; i++) addFile(world, { id: `moved-doc-${String(i).padStart(5, "0")}`, name: `Moved ${i}`, parents: ["elsewhere-folder-1"] });
      },
    });

    // Twelve docs and the read budget is ten: the run stops inside the rescan.
    expect(await run(store, mirror, SOURCES, { now: NOW + 1000 })).toMatchObject({ created: 10 });
    expect(store.cursor).toMatchObject({ phase: "changes", pageToken: "106" });
    expect((store.cursor as { rescan: unknown[] }).rescan.length).toBeGreaterThan(0);

    expect(await run(store, mirror, SOURCES, { now: NOW + 2000 })).toMatchObject({ created: 4 });
    expect(mirror.notes.size).toBe(IMPORTED.length + 12 + 2);
    expect(store.cursor).toEqual(followingFrom("106"));
  });

  it("lists a covered folder again when it is only opened, starred, or renamed, and ignores a folder outside the selection", async () => {
    const { mirror, store, listings, reads, calls } = await imported({ "100": fixture<Json>("changes-folder-touched") });
    const starts = calls.startPageToken;

    const outcome = await run(store, mirror, SOURCES, { now: NOW + 1000 });

    expect(outcome).toMatchObject({ created: 0, updated: 0, removed: 0 });
    expect(new Set(folderListings(listings))).toEqual(new Set([TEAM, SUB]));
    expect(listings.every((l) => l.q.includes(" in parents"))).toBe(true);
    expect(reads).toEqual([]);
    expect(calls.startPageToken).toBe(starts);
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(store.cursor).toEqual(followingFrom("107"));
  });

  it("ignores a folder moved out of the selection until the weekly import, which then removes its files", async () => {
    const { mirror, store, world, listings, calls } = await imported({ "100": fixture<Json>("changes-folder-moved") });
    world.files.set(SUB, { ...world.files.get(SUB)!, parents: ["elsewhere-folder-1"] });

    await run(store, mirror, SOURCES, { now: NOW + 1000 });

    expect(listings).toEqual([]);
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(store.cursor).toEqual(followingFrom("104"));

    const starts = calls.startPageToken;
    const outcome = await run(store, mirror, SOURCES, { now: NOW + 8 * DAY });

    expect(calls.startPageToken).toBe(starts + 1);
    expect(outcome).toMatchObject({ removed: 2 });
    expect(titles(mirror)).toEqual(["Budget", "Roadmap"]);
  });
});

describe("a shared drive in the change feed", () => {
  const withDrive: DriveSource[] = [...SOURCES, { kind: "drive", id: SHARED_DRIVE }];
  const seedDrive = (world: World) => addFile(world, { id: "drive-doc-000001", driveId: SHARED_DRIVE });

  it("ignores a drive the row did not select", async () => {
    const { mirror, store, listings } = await imported({ "100": fixture<Json>("changes-shared-drive") });

    expect((await run(store, mirror, SOURCES, { now: NOW + 1000 })).cursor).toEqual(followingFrom("105"));
    expect(listings).toEqual([]);
  });

  it("lists a selected drive again, and only that drive, when its own entry changes", async () => {
    const { mirror, store, listings, world } = await imported({ "100": fixture<Json>("changes-shared-drive") }, withDrive, { before: seedDrive });
    addFile(world, { id: "drive-doc-000002", driveId: SHARED_DRIVE, modifiedTime: "2026-12-01T10:00:00.000Z" });

    const outcome = await run(store, mirror, withDrive, { now: NOW + 1000 });

    expect(outcome).toMatchObject({ created: 1 });
    expect(listings.map((l) => [l.corpora, l.driveId])).toEqual([["drive", SHARED_DRIVE]]);
    expect(store.cursor).toEqual(followingFrom("105"));
  });

  it("does not list a drive again when it is gone", async () => {
    const gone = { changes: [{ changeType: "drive", driveId: SHARED_DRIVE, removed: true, time: at(0) }], newStartPageToken: "108" };
    const { mirror, store, listings } = await imported({ "100": gone }, withDrive, { before: seedDrive });

    await run(store, mirror, withDrive, { now: NOW + 1000 });

    expect(listings).toEqual([]);
    expect(store.cursor).toEqual(followingFrom("108"));
  });

  it("does not list Shared with me again for any drive change", async () => {
    const onlyShared: DriveSource[] = [{ kind: "shared" }];
    const { mirror, store, listings } = await imported({ "100": fixture<Json>("changes-shared-drive") }, onlyShared);

    await run(store, mirror, onlyShared, { now: NOW + 1000 });

    expect(listings).toEqual([]);
  });
});

describe("a selected folder inside a shared drive", () => {
  const FOLDER = "sd-folder-0000001";
  const INNER = "sd-inner-folder-01";
  const ONLY: DriveSource[] = [{ kind: "folder", id: FOLDER }];
  const seed = (world: World) => {
    const inDrive = { driveId: SHARED_DRIVE, modifiedTime: "2026-12-01T09:00:00.000Z" };
    addFile(world, { id: FOLDER, mimeType: "application/vnd.google-apps.folder", parents: [SHARED_DRIVE], ...inDrive });
    addFile(world, { id: INNER, mimeType: "application/vnd.google-apps.folder", parents: [FOLDER], ...inDrive });
    addFile(world, { id: "sd-doc-top-000001", name: "Top", parents: [FOLDER], ...inDrive });
    addFile(world, { id: "sd-doc-inner-0001", name: "Inner", parents: [INNER], ...inDrive });
  };

  it("lists it, and the folders under it, through the drive it sits in, and asks which drive that is only once", async () => {
    const world = newWorld();
    seed(world);
    world.pageLimit = 1;
    const { listings, lookups } = drive({ changes: noChanges, exports: { "sd-doc-top-000001": "Top text", "sd-doc-inner-0001": "Inner text" } }, world);
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    for (let n = 0; store.cursor.phase !== "changes"; n++) {
      expect(n).toBeLessThan(6);
      await run(store, mirror, ONLY, { now: NOW + n * 1000 });
    }

    expect(titles(mirror)).toEqual(["Inner", "Top"]);
    expect(listings.length).toBeGreaterThan(2);
    expect(listings.map((l) => [l.corpora, l.driveId])).toEqual(listings.map(() => ["drive", SHARED_DRIVE]));
    expect(lookups).toEqual([FOLDER]);
  });

  it.each([404, 403] as const)("lists it as the owner's own when the owner may open the folder but is not a member of its drive (%i)", async (status) => {
    const world = newWorld();
    seed(world);
    world.outsiderOf.add(SHARED_DRIVE);
    world.outsiderStatus = status;
    const { listings } = drive({ changes: noChanges, exports: { "sd-doc-top-000001": "Top text", "sd-doc-inner-0001": "Inner text" } }, world);
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    for (let n = 0; store.cursor.phase !== "changes"; n++) {
      expect(n).toBeLessThan(6);
      await run(store, mirror, ONLY, { now: NOW + n * 1000 });
    }

    expect(titles(mirror)).toEqual(["Inner", "Top"]);
    expect(listings[0]).toMatchObject({ corpora: "drive", driveId: SHARED_DRIVE });
    expect(listings.slice(1).every((l) => l.corpora === "user")).toBe(true);
  });

  it("keeps listing through the drive when Drive refuses for another reason, such as a domain policy", async () => {
    const world = newWorld();
    seed(world);
    world.outsiderOf.add(SHARED_DRIVE);
    Object.assign(world, { outsiderStatus: 403, outsiderReason: "domainPolicy" });
    const { listings } = drive({ changes: noChanges, exports: {} }, world);
    const store: Store = { cursor: {} };

    expect(await run(store, fakeMirror(), ONLY).catch((e: unknown) => e)).toBeInstanceOf(DriveError);
    expect(listings.every((l) => l.corpora === "drive")).toBe(true);
  });

  it("lists a folder of that drive that Drive reports as changed through the drive too", async () => {
    const { mirror, store, listings, world } = await imported(
      { "100": { changes: [{ changeType: "file", fileId: INNER, removed: false, time: at(0), file: { id: INNER, name: "Renamed", mimeType: "application/vnd.google-apps.folder", parents: [FOLDER], driveId: SHARED_DRIVE, trashed: false } }], newStartPageToken: "101" } },
      ONLY,
      { before: seed },
    );
    addFile(world, { id: "sd-doc-new-00001", name: "New", parents: [INNER], driveId: SHARED_DRIVE, modifiedTime: "2026-12-02T09:00:00.000Z" });

    await run(store, mirror, ONLY, { now: NOW + 1000 });

    expect(listings.map((l) => [l.corpora, l.driveId])).toEqual([["drive", SHARED_DRIVE]]);
    expect(mirror.notes.has("sd-doc-new-00001")).toBe(true);
  });
});

describe("the weekly import", () => {
  it("waits a week, then lists everything again without reading a file that did not change", async () => {
    const { mirror, store, calls, listings, reads } = await imported({});
    const starts = calls.startPageToken;

    await run(store, mirror, SOURCES, { now: NOW + 6 * DAY });
    expect(listings).toEqual([]);

    const outcome = await run(store, mirror, SOURCES, { now: NOW + 8 * DAY });

    expect(calls.startPageToken).toBe(starts + 1);
    expect(listings.length).toBeGreaterThan(0);
    expect(reads).toEqual([]);
    expect(outcome).toMatchObject({ created: 0, updated: 0, removed: 0 });
    expect(store.cursor).toMatchObject({ phase: "changes", lastFullImportAt: NOW + 8 * DAY });
  });
});

describe("an import that takes longer than a week", () => {
  it("counts the week from when the import finished, so it does not start another at once", async () => {
    const world = newWorld();
    world.files.clear();
    for (let i = 0; i < 12; i++) addFile(world, sharedDoc(`shared-doc-${String(i).padStart(4, "0")}`));
    const { listings, calls } = drive({ changes: noChanges, exports: {} }, world);
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    const shared: DriveSource[] = [{ kind: "shared" }];

    await run(store, mirror, shared, { now: NOW });
    expect(store.cursor).toMatchObject({ phase: "import" });
    await run(store, mirror, shared, { now: NOW + 8 * DAY });
    expect(store.cursor).toMatchObject({ phase: "changes", lastFullImportAt: NOW + 8 * DAY });
    const starts = calls.startPageToken;
    listings.length = 0;

    await run(store, mirror, shared, { now: NOW + 9 * DAY });

    expect(listings).toEqual([]);
    expect(calls.startPageToken).toBe(starts);
  });
});

describe("changing the selectors or the account", () => {
  it("re-imports without reading unchanged files and sweeps what is no longer selected", async () => {
    const { mirror, store, reads } = await imported({});

    const outcome = await run(store, mirror, [{ kind: "shared" }], { now: NOW + 60_000 });

    expect(outcome).toMatchObject({ created: 0, updated: 0, removed: 2 });
    expect(reads).toEqual([]);
    expect(titles(mirror)).toEqual(["Budget", "Roadmap"]);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("does not re-import for the same selectors in another order", async () => {
    const { mirror, store, listings } = await imported({});

    await run(store, mirror, [...SOURCES].reverse(), { now: NOW + 60_000 });

    expect(listings).toEqual([]);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("re-imports for another account, whatever cursor a run still in flight saved", async () => {
    const { mirror, store, listings } = await imported({});

    await run(store, mirror, SOURCES, { now: NOW + 60_000, email: "other@example.com" });

    expect(listings.length).toBeGreaterThan(0);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("keeps the note of a still-listed file whose read failed during the re-import", async () => {
    const { mirror, store, served, world } = await imported({});
    world.files.set("doc-roadmap-0000", { ...world.files.get("doc-roadmap-0000")!, modifiedTime: "2026-12-03T09:00:00.000Z" });
    drive({ changes: noChanges, exports: { ...served, "doc-roadmap-0000": FAILS } }, world);

    const withDrive: DriveSource[] = [...SOURCES, { kind: "drive", id: SHARED_DRIVE }];
    const outcome = await run(store, mirror, withDrive, { now: NOW + 60_000 });
    // Five steps: four listings, and the hand-over to the sweep.
    expect(store.cursor).toMatchObject({ phase: "sweep" });
    await run(store, mirror, withDrive, { now: NOW + 120_000 });

    expect(outcome).toMatchObject({ removed: 0 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(store.cursor).toEqual(followingFrom("100"));
  });
});

describe("removing many notes", () => {
  it("checks each candidate with Drive, and spreads a large sweep over several runs instead of spending one run's query budget on it", async () => {
    const { mirror, store, lookups } = await imported({});
    withStale(mirror, 40);
    store.cursor = {};

    const first = await run(store, mirror, SOURCES, { now: NOW + 60_000 });
    expect(first.removed).toBe(15);
    expect(checked(lookups)).toHaveLength(15);
    expect(store.cursor).toMatchObject({ phase: "sweep" });
    expect(await run(store, mirror, SOURCES, { now: NOW + 120_000 })).toMatchObject({ removed: 15 });
    expect(store.cursor).toMatchObject({ phase: "sweep" });
    expect(await run(store, mirror, SOURCES, { now: NOW + 180_000 })).toMatchObject({ removed: 10 });

    expect(checked(lookups)).toHaveLength(40);
    expect(store.cursor).toEqual(followingFrom("100"));
    expect(titles(mirror)).toEqual(IMPORTED);
  });

  it("keeps a note whose file Drive still has and still selects, and does not ask about it again", async () => {
    const { mirror, store, world, lookups } = await imported({});
    world.hidden.add("doc-roadmap-0000");

    const outcome = await run(store, mirror, SOURCES, { now: NOW + 8 * DAY });

    expect(outcome).toMatchObject({ removed: 0 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(checked(lookups)).toEqual(["doc-roadmap-0000"]);
    expect(mirror.notes.get("doc-roadmap-0000")!.checkedAt).toBe(NOW + 8 * DAY);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("removes a note whose file Drive has trashed, and one that no longer matches the selectors", async () => {
    const { mirror, store, world } = await imported({});
    world.hidden.add("doc-roadmap-0000").add("sheet-budget-0000");
    world.files.set("doc-roadmap-0000", { ...world.files.get("doc-roadmap-0000")!, trashed: true });
    world.files.set("sheet-budget-0000", { ...world.files.get("sheet-budget-0000")!, sharedWithMeTime: undefined, parents: ["elsewhere-folder-1"] });

    expect(await run(store, mirror, SOURCES, { now: NOW + 8 * DAY })).toMatchObject({ removed: 2 });
    expect(titles(mirror)).toEqual(["Kickoff", "contract.pdf"]);
  });

  it("counts the checks of notes it keeps against the run's cap too", async () => {
    const { mirror, store, world, lookups } = await imported({});
    for (let i = 0; i < 40; i++) {
      addFile(world, sharedDoc(`still-there-${i}`));
      world.hidden.add(`still-there-${i}`);
      mirror.notes.set(`still-there-${i}`, { externalId: `still-there-${i}`, version: "v", title: `Still ${i}`, content: "", checkedAt: NOW });
    }
    store.cursor = {};

    await run(store, mirror, SOURCES, { now: NOW + 60_000 });
    expect(checked(lookups)).toHaveLength(15);
    expect(store.cursor).toMatchObject({ phase: "sweep" });
    await run(store, mirror, SOURCES, { now: NOW + 120_000 });
    await run(store, mirror, SOURCES, { now: NOW + 180_000 });

    expect(checked(lookups)).toHaveLength(40);
    expect(mirror.notes.size).toBe(44);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("spreads a large removal on the change feed over several runs", async () => {
    const stale = Array.from({ length: 20 }, (_, i) => ({ changeType: "file", fileId: `stale-${i}`, removed: true, time: at(i) }));
    const { mirror, store } = await imported({ "100": { changes: stale, newStartPageToken: "101" } });
    withStale(mirror, 20);

    expect(await run(store, mirror, SOURCES, { now: NOW + 1000 })).toMatchObject({ removed: 15 });
    expect(store.cursor).toMatchObject({ phase: "changes", pageToken: "100", applied: expect.objectContaining({ "file:stale-0": at(0), "file:stale-14": at(14) }) });
    expect(await run(store, mirror, SOURCES, { now: NOW + 2000 })).toMatchObject({ removed: 5 });
    expect(store.cursor).toEqual(followingFrom("101"));
  });

  it("applies every change of a page that Drive reorders between two runs, even when a change already applied moves to its end", async () => {
    const entry = (id: string, n: number) => ({ changeType: "file", fileId: id, removed: true, time: at(n) });
    const first = Array.from({ length: 20 }, (_, i) => entry(`stale-${i}`, i));
    const { mirror, store, feed } = await imported({ "100": { changes: first, newStartPageToken: "101" } });
    withStale(mirror, 20);

    expect(await run(store, mirror, SOURCES, { now: NOW + 1000 })).toMatchObject({ removed: 15 });

    // Drive keeps one entry per file: stale-3 changes again, so its old entry goes and a newer one comes last, and every entry after it moves up.
    feed["100"] = { changes: [...first.filter((c) => c.fileId !== "stale-3"), entry("stale-3", 30)], newStartPageToken: "101" };
    await run(store, mirror, SOURCES, { now: NOW + 2000 });

    expect([...mirror.notes.keys()].filter((id) => id.startsWith("stale-"))).toEqual([]);
    expect(store.cursor).toEqual(followingFrom("101"));
  });
});

describe("a change page out of time order", () => {
  it("applies an entry whose time is older than one already applied on the page", async () => {
    // Drive does not promise a page is ordered by time; stale-15 was logged late, with a time before stale-14's.
    const page = Array.from({ length: 20 }, (_, i) => ({ changeType: "file", fileId: `stale-${i}`, removed: true, time: at(i === 15 ? 1 : i) }));
    const { mirror, store } = await imported({ "100": { changes: page, newStartPageToken: "101" } });
    withStale(mirror, 20);

    await run(store, mirror, SOURCES, { now: NOW + 1000 });
    await run(store, mirror, SOURCES, { now: NOW + 2000 });

    expect([...mirror.notes.keys()].filter((id) => id.startsWith("stale-"))).toEqual([]);
    expect(store.cursor).toEqual(followingFrom("101"));
  });
});

describe("walking a file's folders", () => {
  const ROOT_ONLY: DriveSource[] = [{ kind: "folder", id: TEAM }];

  it("says unknown, not no, when the run's folder lookups run out before the walk finishes", async () => {
    const lookups: string[] = [];
    const getFile = async (id: string) => (lookups.push(id), { id, parents: id === SUB ? ["team-mid-folder-1"] : id === "team-mid-folder-1" ? [TEAM] : [] }) as never;
    const file = { id: "pdf-contract-0000", parents: [SUB] } as never;

    expect(await new Selector(ROOT_ONLY, { getFile }, 1).matches(file)).toBe("unknown");
    expect(await new Selector(ROOT_ONLY, { getFile }, 2).matches(file)).toBe("yes");
    expect(lookups).toEqual([SUB, SUB, "team-mid-folder-1"]);
  });

  it("looks a folder up once per run, however many files sit in it", async () => {
    let lookups = 0;
    const getFile = async (id: string) => (lookups++, { id, parents: [TEAM] }) as never;
    const selector = new Selector(ROOT_ONLY, { getFile }, 1);

    for (const id of ["a", "b", "c"]) expect(await selector.matches({ id, parents: [SUB] } as never)).toBe("yes");
    expect(lookups).toBe(1);
  });

  it("stops a page of changes where the run's lookups end, keeps the note it could not place, and resumes there without walking the earlier files again", async () => {
    // Each of the first 50 files sits two unknown folders below the root: 100 lookups. The 51st is a mirrored file the walk cannot reach yet.
    const world = newWorld();
    const changes: Json[] = [];
    for (let i = 0; i < 60; i++) {
      addFile(world, { id: `up-${i}-parent`, mimeType: "application/vnd.google-apps.folder", parents: [`up-${i}-grand`] });
      addFile(world, { id: `up-${i}-grand`, mimeType: "application/vnd.google-apps.folder", parents: [] });
      const file = i === 50 ? world.files.get("pdf-contract-0000")! : { id: `noise-${i}`, name: `Noise ${i}`, mimeType: DOC, modifiedTime: "2026-12-02T09:00:00.000Z", parents: [`up-${i}-parent`], ownedByMe: true, trashed: false };
      changes.push({ changeType: "file", fileId: file.id, removed: false, time: at(i), file });
    }
    const { mirror, store, lookups } = await imported({ "100": { changes, newStartPageToken: "101" } }, ROOT_ONLY, {
      after: (w) => {
        for (const [id, file] of world.files) if (!w.files.has(id)) w.files.set(id, file);
      },
    });

    const first = await run(store, mirror, ROOT_ONLY, { now: NOW + 1000 });

    expect(first.removed).toBe(0);
    expect(mirror.notes.has("pdf-contract-0000")).toBe(true);
    expect(lookups).toHaveLength(100);
    expect(store.cursor).toMatchObject({ phase: "changes", pageToken: "100", applied: expect.objectContaining({ "file:noise-0": at(0), "file:noise-49": at(49) }) });

    await run(store, mirror, ROOT_ONLY, { now: NOW + 2000 });

    expect(lookups).toHaveLength(100 + 1 + 2 * 9);
    expect(mirror.notes.has("pdf-contract-0000")).toBe(true);
    expect(store.cursor).toEqual(followingFrom("101"));
  });
});

describe("a rescan that Drive rejects", () => {
  it("reads that listing again from its first page", async () => {
    const world = newWorld();
    world.rejectPageTokens = true;
    const { listings } = drive({ changes: noChanges, exports }, world);
    const mirror = fakeMirror();
    const store: Store = { cursor: await savedCursor(SOURCES, { phase: "changes", pageToken: "100", rescan: [{ kind: "folder", id: TEAM }], rescanPageToken: "expired", lastFullImportAt: NOW }) };

    await run(store, mirror, SOURCES, { now: NOW + 1000 });

    expect(folderListings(listings).slice(0, 2)).toEqual([TEAM, TEAM]);
    expect(listings.map((l) => l.pageToken).slice(0, 2)).toEqual(["expired", null]);
    expect(titles(mirror)).toEqual(["Kickoff", "contract.pdf"]);
  });
});
describe("a file that cannot be read", () => {
  const ROADMAP = "doc-roadmap-0000";
  const REAL = "2026-12-01T09:00:00.000Z|Roadmap";

  /** One more import of the same listing, as a later pass over the file would be. */
  async function again(world: World, store: Store, mirror: FakeMirror, served: Record<string, string>, minutes: number) {
    const state = drive({ changes: noChanges, exports: served }, world);
    store.cursor = {};
    await run(store, mirror, SOURCES, { now: NOW + minutes * 60_000 });
    return state.reads;
  }

  it.each([
    ["a timeout", TIMES_OUT, "시간 초과"],
    ["a dropped connection", OFFLINE, "읽기 실패"],
    ["a refusal of this file alone", FAILS, "읽기 실패"],
  ])("keeps a placeholder saying why after %s, retries on the next passes, and gives up after three attempts", async (_name, body, reason) => {
    const world = newWorld();
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    const broken = { ...exports, [ROADMAP]: body };
    drive({ changes: noChanges, exports: broken }, world);

    const first = await run(store, mirror, SOURCES);

    expect(first).toMatchObject({ created: 4 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(mirror.notes.get(ROADMAP)!.content).toContain(`건너뜀 (${reason})`);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(`failed:1:${REAL}`);
    expect(store.cursor).toEqual(followingFrom("100"));

    expect(await again(world, store, mirror, broken, 1)).toEqual([ROADMAP]);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(`failed:2:${REAL}`);
    expect(await again(world, store, mirror, broken, 2)).toEqual([ROADMAP]);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(REAL);

    expect(await again(world, store, mirror, broken, 3)).toEqual([]);
    expect(mirror.notes.get(ROADMAP)!.content).toContain(`건너뜀 (${reason})`);
  });

  it("keeps a note's text when a later read of a newer version fails, and retries it", async () => {
    const { mirror, store, world, served } = await imported({});
    const roadmap = world.files.get(ROADMAP)!;
    world.files.set(ROADMAP, { ...roadmap, modifiedTime: "2026-12-03T09:00:00.000Z" });

    const reads = await again(world, store, mirror, { ...served, [ROADMAP]: TIMES_OUT }, 1);

    expect(reads).toEqual([ROADMAP]);
    expect(mirror.notes.get(ROADMAP)!.content).toContain("Ship it.");
    expect(mirror.notes.get(ROADMAP)!.version).toBe("failed:1:2026-12-03T09:00:00.000Z|Roadmap");
  });

  it("replaces the placeholder with the file's text once a later read works", async () => {
    const world = newWorld();
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    drive({ changes: noChanges, exports: { ...exports, [ROADMAP]: TIMES_OUT } }, world);
    await run(store, mirror, SOURCES);

    expect(await again(world, store, mirror, exports, 1)).toEqual([ROADMAP]);

    expect(mirror.notes.get(ROADMAP)).toMatchObject({ version: REAL });
    expect(mirror.notes.get(ROADMAP)!.content).toContain("Ship it.");
  });

  it("tries a file again from the start once it changes after Drive gave up on it", async () => {
    const world = newWorld();
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    const broken = { ...exports, [ROADMAP]: FAILS };
    drive({ changes: noChanges, exports: broken }, world);
    await run(store, mirror, SOURCES);
    await again(world, store, mirror, broken, 1);
    await again(world, store, mirror, broken, 2);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(REAL);

    world.files.set(ROADMAP, { ...world.files.get(ROADMAP)!, modifiedTime: "2026-12-04T09:00:00.000Z" });
    const state = drive({ changes: noChanges, exports: broken }, world);
    store.cursor = {};
    await run(store, mirror, SOURCES, { now: NOW + 180_000 });

    expect(state.reads).toEqual([ROADMAP]);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(`failed:1:2026-12-04T09:00:00.000Z|Roadmap`);
  });

  describe("on a run that has reads to spare", () => {
    /** A mirror holding the failed placeholder of the roadmap, and the change feed it follows. */
    async function failedRoadmap() {
      const world = newWorld();
      const mirror = fakeMirror();
      const store: Store = { cursor: {} };
      drive({ changes: noChanges, exports: { ...exports, [ROADMAP]: TIMES_OUT } }, world);
      await run(store, mirror, SOURCES);
      expect(mirror.notes.get(ROADMAP)!.version).toBe(`failed:1:${REAL}`);
      return { world, mirror, store };
    }

    it("reads the file again with no listing and no change, and replaces the placeholder", async () => {
      const { world, mirror, store } = await failedRoadmap();
      const state = drive({ changes: noChanges, exports }, world);

      await run(store, mirror, SOURCES, { now: NOW + 60_000 });

      expect(state.reads).toEqual([ROADMAP]);
      expect(state.listings).toEqual([]);
      expect(mirror.notes.get(ROADMAP)).toMatchObject({ version: REAL });
      expect(mirror.notes.get(ROADMAP)!.content).toContain("Ship it.");
    });

    it("removes the placeholder of a file that is gone, or that is no longer selected, instead of reading it", async () => {
      const { world, mirror, store } = await failedRoadmap();
      const state = drive({ changes: noChanges, exports }, world);
      world.files.set(ROADMAP, { ...world.files.get(ROADMAP)!, sharedWithMeTime: undefined, ownedByMe: true });

      expect(await run(store, mirror, SOURCES, { now: NOW + 60_000 })).toMatchObject({ removed: 1 });
      expect(mirror.notes.has(ROADMAP)).toBe(false);

      mirror.notes.set("doc-vanished-0000", { externalId: "doc-vanished-0000", version: "failed:1:v", title: "Vanished", content: "", checkedAt: NOW });
      expect(await run(store, mirror, SOURCES, { now: NOW + 120_000 })).toMatchObject({ removed: 1 });
      expect(mirror.notes.has("doc-vanished-0000")).toBe(false);
      expect(state.reads).toEqual([]);
    });

    it("keeps the feed's work and stays healthy when Drive fails during a retry", async () => {
      const { world, mirror, store } = await failedRoadmap();
      drive({ changes: noChanges, exports: { ...exports, [ROADMAP]: THROTTLED } }, world);

      const outcome = await run(store, mirror, SOURCES, { now: NOW + 60_000 });

      expect(outcome.cursor).toMatchObject({ phase: "changes" });
      expect(mirror.notes.get(ROADMAP)!.version).toMatch(/^failed:1:/);
    });

    it("still asks the owner to sign in again when the sign-in is lost during a retry", async () => {
      const { world, mirror, store } = await failedRoadmap();
      drive({ changes: { "100": { changes: [], newStartPageToken: "105" } }, exports }, world);
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(String(input)).pathname === `/drive/v3/files/${ROADMAP}` ? new Response("{}", { status: 401 }) : realFetch(input, init),
      );

      const failed = await run(store, mirror, SOURCES, { now: NOW + 60_000 }).catch((e: unknown) => e);

      expect(failed).toBeInstanceOf(SigninRequiredError);
      expect(store.cursor).toMatchObject({ phase: "changes", pageToken: "105" });
      expect(store.cursor).not.toHaveProperty("inflight");
    });

    it("sends a failed read Drive cannot settle to the back of the line, so the others still get their turn", async () => {
      const world = newWorld();
      world.files.clear();
      const mirror = fakeMirror();
      const ids = Array.from({ length: 12 }, (_, i) => `shared-doc-${String(i).padStart(4, "0")}`);
      for (const [i, id] of ids.entries()) {
        if (i >= 10) addFile(world, sharedDoc(id));
        mirror.notes.set(id, { externalId: id, version: `failed:1:${i >= 10 ? versionOf(world.files.get(id) as never) : "v"}`, title: id, content: "", checkedAt: NOW - 1000 + i });
      }
      const state = drive({ changes: noChanges, exports: {} }, world);
      // The first ten answer a 400 to every lookup: Drive cannot say whether they are still there.
      const realFetch = globalThis.fetch;
      vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const id = /\/drive\/v3\/files\/([^/?]+)$/.exec(new URL(String(input)).pathname)?.[1];
        if (id && ids.slice(0, 10).includes(id)) return Response.json(failure(400, "badRequest").__failure__, { status: 400 });
        return realFetch(input, init);
      });
      const store: Store = { cursor: await savedCursor([{ kind: "shared" }], { phase: "changes", pageToken: "100", rescan: [], lastFullImportAt: NOW }) };

      await run(store, mirror, [{ kind: "shared" }], { now: NOW + 1000 });
      await run(store, mirror, [{ kind: "shared" }], { now: NOW + 2000 });

      expect(state.reads.sort()).toEqual(ids.slice(10));
    });

    it("spends no more than the run's reads on retries, and the rest wait for the next run", async () => {
      const world = newWorld();
      world.files.clear();
      const mirror = fakeMirror();
      for (let i = 0; i < 12; i++) {
        const id = `shared-doc-${String(i).padStart(4, "0")}`;
        addFile(world, sharedDoc(id));
        mirror.notes.set(id, { externalId: id, version: `failed:1:${versionOf(world.files.get(id) as never)}`, title: id, content: "", checkedAt: NOW - 1000 + i });
      }
      const state = drive({ changes: noChanges, exports: {} }, world);
      const store: Store = { cursor: await savedCursor([{ kind: "shared" }], { phase: "changes", pageToken: "100", rescan: [], lastFullImportAt: NOW }) };

      await run(store, mirror, [{ kind: "shared" }], { now: NOW + 1000 });
      expect(state.reads).toHaveLength(10);

      await run(store, mirror, [{ kind: "shared" }], { now: NOW + 2000 });
      expect(state.reads).toHaveLength(12);
      expect(new Set(state.reads).size).toBe(12);
    });
  });

  describe("whose read stopped the run twice", () => {
    const interrupted = { id: ROADMAP, attempts: 2 };

    it("gets a placeholder saying so, and is not read again until it changes", async () => {
      const state = drive({ changes: noChanges, exports });
      const mirror = fakeMirror();
      const store: Store = { cursor: await savedCursor(SOURCES, { phase: "import", queue: [{ kind: "shared" }], startPageToken: "100", startedAt: NOW, inflight: interrupted }) };

      await run(store, mirror, SOURCES);

      expect(state.reads).not.toContain(ROADMAP);
      expect(mirror.notes.get(ROADMAP)).toMatchObject({ version: REAL });
      expect(mirror.notes.get(ROADMAP)!.content).toContain("건너뜀 (처리 중 중단됨)");

      state.reads.length = 0;
      store.cursor = {};
      await run(store, mirror, SOURCES, { now: NOW + 60_000 });
      expect(state.reads).not.toContain(ROADMAP);
    });

    it("keeps the text of a note that has it, and stores the new version so the next pass does not read it", async () => {
      const { mirror, store, reads, served } = await imported({ "100": fixture<Json>("changes-edited") });
      served[ROADMAP] = "# Roadmap 2027\n\nNever read.";
      store.cursor = { ...store.cursor, inflight: interrupted };

      await run(store, mirror, SOURCES, { now: NOW + 1000 });

      expect(reads).toEqual([]);
      expect(mirror.notes.get(ROADMAP)).toMatchObject({ version: "2026-12-02T09:00:00.000Z|Roadmap 2027" });
      expect(mirror.notes.get(ROADMAP)!.content).toContain("Ship it.");
    });
  });

  it("goes on with the other files when one file's body breaks off with a plain TypeError", async () => {
    drive({ changes: noChanges, exports: { ...exports, "sheet-budget-0000": BODY_BREAKS } });
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    expect(await run(store, mirror, SOURCES)).toMatchObject({ created: 4 });

    expect(mirror.notes.get("sheet-budget-0000")!.content).toContain("건너뜀 (읽기 실패)");
    expect(mirror.notes.get(ROADMAP)!.content).toContain("Ship it.");
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("stops the run, and writes no placeholder, when Drive's daily quota is spent", async () => {
    drive({ changes: noChanges, exports: { ...exports, "doc-roadmap-0000": DAILY_LIMIT } });
    const mirror = fakeMirror();

    expect(await run({ cursor: {} }, mirror, SOURCES).catch((e: unknown) => e)).toBeInstanceOf(DriveError);
    expect(mirror.notes.has("doc-roadmap-0000")).toBe(false);
  });

  it("stops the run, and writes no placeholder, when Drive rate-limits a read", async () => {
    drive({ changes: noChanges, exports: { ...exports, [ROADMAP]: THROTTLED } });
    const mirror = fakeMirror();

    const failed = await syncDrive(context({ cursor: {} }, mirror, SOURCES)).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(DriveError);
    expect(mirror.notes.has(ROADMAP)).toBe(false);
  });

  it.each([
    ["a dropped connection", "list", "api"],
    ["a dropped connection to the token endpoint", "token", "token"],
  ] as const)("stops the run on %s outside a file read", async (_name, offline, during) => {
    drive({ changes: noChanges, exports, offline });
    const expired = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: offline === "token" ? 0 : NOW + 3_600_000 * 24 * 365, scope: "x" } });

    const failed = await syncDrive(context({ cursor: {} }, fakeMirror(), SOURCES, { login: expired })).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(NetworkError);
    expect((failed as InstanceType<typeof NetworkError>).during).toBe(during);
  });
});

describe("a lost sign-in", () => {
  it("asks the owner to sign in again when Google refuses the refresh token", async () => {
    drive({ changes: noChanges, exports });
    const expired = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: 0, scope: "x" } });

    const failed = await syncDrive(context({ cursor: {} }, fakeMirror(), SOURCES, { login: expired })).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(SigninRequiredError);
  });
});

describe("D1 queries against the declared worst case", () => {
  /** The real mirror on a real schema, which counts every statement the run sends to D1. */
  async function realMirror() {
    const store = testDb();
    database.current = store.db;
    await store.db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
    await store.db.insert(integrations).values({ id: "int_1", provider: "google", name: "Drive", workspaceId: "ws_1", secretEnc: "", status: "active", config: {}, cursor: {} });
    return new Mirror({ id: "int_1", provider: "google", workspaceId: "ws_1", containerId: null });
  }

  /** What `job` spent, plus the enrichment each note it wrote schedules later in the same invocation. */
  const spentBy = (job: () => Promise<{ created: number; updated: number }>) =>
    withQueryBudget(async () => {
      const outcome = await job();
      return queriesSpent() + QUERIES.enrichment * (outcome.created + outcome.updated);
    });

  it("a run that reads the most files it may stays within maxQueries", async () => {
    const world = newWorld();
    world.files.clear();
    for (let i = 0; i < 12; i++) addFile(world, sharedDoc(`shared-doc-${String(i).padStart(4, "0")}`));
    drive({ changes: noChanges, exports: {} }, world);
    const mirror = await realMirror();
    const store: Store = { cursor: {} };

    const spent = await spentBy(async () => {
      const outcome = await run(store, mirror, [{ kind: "shared" }]);
      expect(outcome.created).toBe(10);
      return outcome;
    });
    expect(spent).toBeLessThanOrEqual(provider.maxQueries);
  });

  it("a run that removes the most files it may stays within maxQueries", async () => {
    const feed: NonNullable<Pages["changes"]> = { ...noChanges };
    drive({ changes: feed, exports }, newWorld());
    const mirror = await realMirror();
    const store: Store = { cursor: {} };
    await run(store, mirror, SOURCES);
    for (let i = 0; i < 20; i++) await mirror.upsert({ externalId: `stale-${i}`, version: "v", title: `Stale ${i}`, content: "x" }, NOW - 10_000);
    feed["100"] = { changes: Array.from({ length: 20 }, (_, i) => ({ changeType: "file", fileId: `stale-${i}`, removed: true, time: at(i) })), newStartPageToken: "101" };

    const spent = await spentBy(async () => {
      const outcome = await run(store, mirror, SOURCES, { now: NOW + 1000 });
      expect(outcome.removed).toBe(15);
      return outcome;
    });
    expect(spent).toBeLessThanOrEqual(provider.maxQueries);
  });
});
