import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DriveSource } from "../../shared/drive.ts";
import type { Integration } from "../db/schema.ts";
import type { MirrorItem } from "./mirror.ts";
import { SigninRequiredError } from "./oauth.ts";
import { IDS_PER_QUERY } from "./types.ts";

const ai = vi.hoisted(() => ({ toMarkdown: async (files: Array<{ name: string }>) => files.map((f) => ({ name: f.name, format: "markdown", data: `# ${f.name}\n\n| item | cost |\n| --- | --- |\n| tools | 10 |` })) }));
vi.mock("cloudflare:workers", () => ({ env: { AI: ai, GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret", ENCRYPTION_KEY: "k" } }));
vi.mock("../domain/notes.ts", () => ({ MAX_CONTENT_CHARS: 100_000 }));

const { fingerprintOf, Selector, syncDrive } = await import("./google.ts");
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
const NOW = Date.parse("2026-12-02T00:00:00Z");
const TEAM = "team-folder-00001";
const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: NOW + 3_600_000 * 24 * 365, scope: "x" } });

const failure = (status: number, reason: string, location?: string) => ({ __failure__: { error: { code: status, errors: [{ reason, ...(location ? { location, locationType: "parameter" } : {}) }] } }, status });
const isFailure = (page: unknown): page is ReturnType<typeof failure> => typeof page === "object" && page !== null && "__failure__" in page;

type Stored = MirrorItem & { checkedAt: number };

/** The notes a row holds, as a mirror writes them: an in-memory stand-in with the real mirror's rules for versions, touch, and unseen items. */
function fakeMirror() {
  const notes = new Map<string, Stored>();
  const calls = { versions: 0, touch: 0, remove: 0 };
  const mirror: DriveMirror = {
    versions: async (ids) => {
      calls.versions += Math.ceil(ids.length / IDS_PER_QUERY);
      return new Map(ids.flatMap((id) => (notes.has(id) ? [[id, notes.get(id)!.version] as const] : [])));
    },
    touch: async (ids, now = Date.now()) => {
      calls.touch += Math.ceil(ids.length / IDS_PER_QUERY);
      for (const id of ids) if (notes.has(id)) notes.get(id)!.checkedAt = now;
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

interface Pages {
  /** Listing pages by page token ("" is the first); a token with no page is one Drive rejects. */
  files?: Record<string, Json | ReturnType<typeof failure>>;
  changes?: Record<string, Json | ReturnType<typeof failure>>;
  exports?: Record<string, string>;
  parents?: Record<string, Json>;
  /** The network drops the call to the token endpoint, or to files.list. */
  offline?: "token" | "list";
}

/** A Drive that answers from recorded JSON, and counts what it was asked to read. */
function drive(pages: Pages) {
  const reads: string[] = [];
  const listings: URLSearchParams[] = [];
  const parents = pages.parents ?? fixture<Record<string, Json>>("folder-parents");
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const q = url.searchParams;
    if (url.host === "oauth2.googleapis.com" && pages.offline === "token") throw new TypeError("fetch failed");
    if (url.host === "oauth2.googleapis.com") return Response.json(fixture("token-invalid-grant"), { status: 400 });
    if (url.pathname === "/drive/v3/changes/startPageToken") return Response.json(fixture("start-page-token"));
    if (url.pathname === "/drive/v3/files") {
      if (pages.offline === "list") throw new TypeError("fetch failed");
      listings.push(q);
      const page = pages.files?.[q.get("pageToken") ?? ""];
      if (isFailure(page)) return Response.json(page.__failure__, { status: page.status });
      if (!page) return Response.json(failure(400, "invalid", "pageToken").__failure__, { status: 400 });
      const copy = structuredClone(page) as { files: Array<{ sharedWithMeTime?: string }> };
      // Drive applies the query server-side; only the one narrowing the sync relies on is reproduced.
      if (q.get("q")?.includes("sharedWithMe = true")) copy.files = copy.files.filter((f) => f.sharedWithMeTime);
      return Response.json(copy);
    }
    if (url.pathname === "/drive/v3/changes") {
      const page = pages.changes?.[q.get("pageToken")!];
      if (isFailure(page)) return Response.json(page.__failure__, { status: page.status });
      return page ? Response.json(page) : Response.json(failure(400, "invalid", "pageToken").__failure__, { status: 400 });
    }
    const exported = /^\/drive\/v3\/files\/([^/]+)\/export$/.exec(url.pathname);
    if (exported) {
      reads.push(exported[1]!);
      const body = pages.exports?.[exported[1]!];
      if (body === OFFLINE) throw new TypeError("fetch failed");
      if (body === TIMES_OUT) throw new DOMException("The operation timed out", "TimeoutError");
      if (body === BODY_BREAKS) return new Response(new ReadableStream({ start: (c) => c.error(new TypeError("terminated")) }));
      if (body === THROTTLED) return Response.json(failure(429, "rateLimitExceeded").__failure__, { status: 429 });
      return body === FAILS ? Response.json(failure(400, "badRequest").__failure__, { status: 400 }) : new Response(body ?? "");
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
  return { reads, listings, fetchMock };
}

interface Store {
  cursor: Record<string, unknown>;
}

function context(store: Store, mirror: FakeMirror, sources: DriveSource[], { now = NOW, login = secret, email }: { now?: number; login?: string; email?: string } = {}): DriveContext {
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

const listing = () => ({ "": fixture<Json>("files-page-1"), "files-p2": fixture<Json>("files-page-2") });
const noChanges: Pages["changes"] = { "100": { changes: [], newStartPageToken: "100" } };
const exports = { "doc-roadmap-0000": "# Roadmap\n\nShip it.", "slides-kickoff-00": "Kickoff slides", "sheet-budget-0000": "xlsx-bytes" };

async function run(store: Store, mirror: FakeMirror, sources: DriveSource[], options?: Parameters<typeof context>[3]) {
  const outcome = await syncDrive(context(store, mirror, sources, options));
  store.cursor = outcome.cursor;
  return outcome;
}

const titles = (mirror: FakeMirror) => [...mirror.notes.values()].map((n) => n.title).sort();
const SOURCES: DriveSource[] = [{ kind: "shared" }, { kind: "folder", id: TEAM }];
const IMPORTED = ["Budget", "Kickoff", "Roadmap", "contract.pdf"];
const followingFrom = (pageToken: string) => ({ phase: "changes", pageToken, fingerprint: expect.any(String) });

/** A cursor Drive's sync would have saved for these selectors. */
const savedCursor = async (sources: DriveSource[], cursor: Record<string, unknown>, email?: string) => ({ ...cursor, fingerprint: await fingerprintOf({ sources, ...(email ? { email } : {}) }) });

/** A listing with files that nothing selected shows, so a sweep has something to remove. */
const withStale = (mirror: FakeMirror, count: number, checkedAt = NOW - 10_000) => {
  for (let i = 0; i < count; i++) mirror.notes.set(`stale-${i}`, { externalId: `stale-${i}`, version: "v", title: `Stale ${i}`, content: "", checkedAt });
};

afterEach(() => vi.unstubAllGlobals());

/** A mirror that has finished the first import of the recorded listing, and the change feed from there. */
async function imported(changes: Pages["changes"], sources = SOURCES) {
  const feed: NonNullable<Pages["changes"]> = { ...noChanges };
  const served = { ...exports };
  const state = drive({ files: listing(), changes: feed, exports: served });
  const mirror = fakeMirror();
  const store: Store = { cursor: {} };
  await run(store, mirror, sources);
  Object.assign(feed, changes);
  state.reads.length = 0;
  return { mirror, store, served, ...state };
}

describe("the first run", () => {
  it("imports what the selectors match, reads each kind of file its own way, and moves on to following changes", async () => {
    const { reads } = drive({ files: listing(), changes: noChanges, exports });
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

  it("looks up what is mirrored once per page and marks the page's files seen in one write", async () => {
    const { listings } = drive({ files: listing(), changes: noChanges, exports });
    const mirror = fakeMirror();

    await run({ cursor: {} }, mirror, SOURCES);

    expect(listings).toHaveLength(2);
    expect(mirror.calls).toMatchObject({ versions: 2, touch: 2 });
    // Drive's own list order keeps a page boundary from hiding a file that is edited mid-import.
    expect(listings[0]!.get("orderBy")).toBe("modifiedTime");
  });

  it("reads only so many files per run and finishes the import on the next", async () => {
    const files = Array.from({ length: 12 }, (_, i) => ({ id: `shared-doc-${String(i).padStart(4, "0")}`, name: `Doc ${i}`, mimeType: "application/vnd.google-apps.document", modifiedTime: "2026-12-01T09:00:00.000Z", sharedWithMeTime: "2026-11-20T00:00:00.000Z", ownedByMe: false }));
    drive({ files: { "": { files } }, changes: noChanges, exports: {} });
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    expect(await run(store, mirror, [{ kind: "shared" }])).toMatchObject({ created: 10 });
    expect(store.cursor).toMatchObject({ phase: "import", startPageToken: "100" });
    expect(await run(store, mirror, [{ kind: "shared" }], { now: NOW + 1000 })).toMatchObject({ created: 2 });
    expect(mirror.notes.size).toBe(12);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("starts the import over when Drive rejects the saved listing page token", async () => {
    drive({ files: listing(), changes: noChanges, exports });
    const store: Store = { cursor: await savedCursor(SOURCES, { phase: "import", startPageToken: "100", pageToken: "expired", startedAt: NOW }) };

    expect((await run(store, fakeMirror(), SOURCES)).cursor).toEqual({});
  });

  it("does not take a missing first listing page for an empty one, so no note is swept", async () => {
    drive({ files: { "": failure(404, "notFound") }, changes: noChanges, exports });
    const mirror = fakeMirror();
    withStale(mirror, 3);

    const failed = await run({ cursor: {} }, mirror, SOURCES).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(DriveError);
    expect(mirror.notes.size).toBe(3);
  });

  it("does not sweep after a listing Drive says left files out", async () => {
    drive({ files: { "": { ...fixture<Json>("files-page-1"), incompleteSearch: true }, "files-p2": fixture<Json>("files-page-2") }, changes: noChanges, exports });
    const mirror = fakeMirror();
    withStale(mirror, 3);
    const store: Store = { cursor: {} };

    expect(await run(store, mirror, SOURCES)).toMatchObject({ created: 4, removed: 0 });

    expect(mirror.notes.size).toBe(7);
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
    const changes = Array.from({ length: 90 }, (_, i) => ({ changeType: "file", fileId: `unrelated-file-${i}`, removed: true }));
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

  it("lists everything again when a selected folder moves, because its files get no change of their own", async () => {
    const { mirror, store } = await imported({ "100": fixture<Json>("changes-folder-moved") });

    expect((await run(store, mirror, SOURCES, { now: NOW + 1000 })).cursor).toEqual({});

    // The folder now sits outside the selection, so the listing shows none of its files.
    const moved = { ...fixture<Record<string, Json>>("folder-parents"), "team-sub-folder-1": { id: "team-sub-folder-1", parents: ["elsewhere-folder-1"] } };
    drive({ files: listing(), changes: noChanges, exports, parents: moved });
    expect(await run(store, mirror, SOURCES, { now: NOW + 2000 })).toMatchObject({ removed: 2 });
    expect(titles(mirror)).toEqual(["Budget", "Roadmap"]);
  });

  it("lists everything again when a shared drive appears or goes, if the row follows shared drives", async () => {
    const { mirror, store } = await imported({ "100": fixture<Json>("changes-shared-drive") });
    expect((await run(store, mirror, SOURCES, { now: NOW + 1000 })).cursor).toEqual({});
  });

  it("ignores a shared drive change and a folder change when no selector depends on them", async () => {
    const onlyFolder: DriveSource[] = [{ kind: "folder", id: TEAM }];
    const drives = await imported({ "100": fixture<Json>("changes-shared-drive") }, onlyFolder);
    expect((await run(drives.store, drives.mirror, onlyFolder, { now: NOW + 1000 })).cursor).toEqual(followingFrom("105"));

    const onlyShared: DriveSource[] = [{ kind: "shared" }];
    const folders = await imported({ "100": fixture<Json>("changes-folder-moved") }, onlyShared);
    expect((await run(folders.store, folders.mirror, onlyShared, { now: NOW + 1000 })).cursor).toEqual(followingFrom("104"));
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
    listings.length = 0;

    await run(store, mirror, [...SOURCES].reverse(), { now: NOW + 60_000 });

    expect(listings).toEqual([]);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("re-imports for another account, whatever cursor a run still in flight saved", async () => {
    const { mirror, store, listings } = await imported({});
    listings.length = 0;

    await run(store, mirror, SOURCES, { now: NOW + 60_000, email: "other@example.com" });

    expect(listings.length).toBeGreaterThan(0);
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("keeps the note of a still-listed file whose read failed during the re-import", async () => {
    const { mirror, store, served } = await imported({});
    const page = fixture<{ files: Array<{ id: string; modifiedTime: string }> }>("files-page-1");
    page.files.find((f) => f.id === "doc-roadmap-0000")!.modifiedTime = "2026-12-03T09:00:00.000Z";
    drive({ files: { ...listing(), "": page }, changes: noChanges, exports: { ...served, "doc-roadmap-0000": FAILS } });

    const outcome = await run(store, mirror, [...SOURCES, { kind: "drive", id: "some-shared-drive-1" }], { now: NOW + 60_000 });

    expect(outcome).toMatchObject({ removed: 0 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(store.cursor).toEqual(followingFrom("100"));
  });
});

describe("removing many notes", () => {
  it("spreads a large sweep over several runs instead of spending one run's query budget on it", async () => {
    const { mirror, store } = await imported({});
    withStale(mirror, 40);
    store.cursor = {};

    const first = await run(store, mirror, SOURCES, { now: NOW + 60_000 });
    expect(first.removed).toBe(15);
    expect(store.cursor).toMatchObject({ phase: "sweep" });
    expect(await run(store, mirror, SOURCES, { now: NOW + 120_000 })).toMatchObject({ removed: 15 });
    expect(store.cursor).toMatchObject({ phase: "sweep" });
    expect(await run(store, mirror, SOURCES, { now: NOW + 180_000 })).toMatchObject({ removed: 10 });

    expect(store.cursor).toEqual(followingFrom("100"));
    expect(titles(mirror)).toEqual(IMPORTED);
  });

  it("spreads a large removal on the change feed over several runs", async () => {
    const stale = Array.from({ length: 20 }, (_, i) => ({ changeType: "file", fileId: `stale-${i}`, removed: true }));
    const { mirror, store } = await imported({ "100": { changes: stale, newStartPageToken: "101" } });
    withStale(mirror, 20);

    expect(await run(store, mirror, SOURCES, { now: NOW + 1000 })).toMatchObject({ removed: 15 });
    expect(store.cursor).toEqual(followingFrom("100"));
    expect(await run(store, mirror, SOURCES, { now: NOW + 2000 })).toMatchObject({ removed: 5 });
    expect(store.cursor).toEqual(followingFrom("101"));
  });
});

describe("a file that cannot be read", () => {
  const ROADMAP = "doc-roadmap-0000";
  const REAL = "2026-12-01T09:00:00.000Z|Roadmap";

  /** One more import of the same listing, as a later pass over the file would be. */
  async function again(store: Store, mirror: FakeMirror, served: Record<string, string>, minutes: number) {
    const state = drive({ files: listing(), changes: noChanges, exports: served });
    store.cursor = {};
    await run(store, mirror, SOURCES, { now: NOW + minutes * 60_000 });
    return state.reads;
  }

  it.each([
    ["a timeout", TIMES_OUT, "시간 초과"],
    ["a dropped connection", OFFLINE, "읽기 실패"],
    ["a refusal of this file alone", FAILS, "읽기 실패"],
  ])("keeps a placeholder saying why after %s, retries on the next passes, and gives up after three attempts", async (_name, body, reason) => {
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    const broken = { ...exports, [ROADMAP]: body };
    drive({ files: listing(), changes: noChanges, exports: broken });

    const first = await run(store, mirror, SOURCES);

    expect(first).toMatchObject({ created: 4 });
    expect(titles(mirror)).toEqual(IMPORTED);
    expect(mirror.notes.get(ROADMAP)!.content).toContain(`건너뜀 (${reason})`);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(`failed:1:${REAL}`);
    expect(store.cursor).toEqual(followingFrom("100"));

    expect(await again(store, mirror, broken, 1)).toEqual([ROADMAP]);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(`failed:2:${REAL}`);
    expect(await again(store, mirror, broken, 2)).toEqual([ROADMAP]);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(REAL);

    expect(await again(store, mirror, broken, 3)).toEqual([]);
    expect(mirror.notes.get(ROADMAP)!.content).toContain(`건너뜀 (${reason})`);
  });

  it("replaces the placeholder with the file's text once a later read works", async () => {
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    drive({ files: listing(), changes: noChanges, exports: { ...exports, [ROADMAP]: TIMES_OUT } });
    await run(store, mirror, SOURCES);

    expect(await again(store, mirror, exports, 1)).toEqual([ROADMAP]);

    expect(mirror.notes.get(ROADMAP)).toMatchObject({ version: REAL });
    expect(mirror.notes.get(ROADMAP)!.content).toContain("Ship it.");
  });

  it("tries a file again from the start once it changes after Drive gave up on it", async () => {
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };
    const broken = { ...exports, [ROADMAP]: FAILS };
    drive({ files: listing(), changes: noChanges, exports: broken });
    await run(store, mirror, SOURCES);
    await again(store, mirror, broken, 1);
    await again(store, mirror, broken, 2);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(REAL);

    const page = fixture<{ files: Array<{ id: string; modifiedTime: string }> }>("files-page-1");
    page.files.find((f) => f.id === ROADMAP)!.modifiedTime = "2026-12-04T09:00:00.000Z";
    const state = drive({ files: { ...listing(), "": page }, changes: noChanges, exports: broken });
    store.cursor = {};
    await run(store, mirror, SOURCES, { now: NOW + 180_000 });

    expect(state.reads).toEqual([ROADMAP]);
    expect(mirror.notes.get(ROADMAP)!.version).toBe(`failed:1:2026-12-04T09:00:00.000Z|Roadmap`);
  });

  it("goes on with the other files when one file's body breaks off with a plain TypeError", async () => {
    drive({ files: listing(), changes: noChanges, exports: { ...exports, "sheet-budget-0000": BODY_BREAKS } });
    const mirror = fakeMirror();
    const store: Store = { cursor: {} };

    expect(await run(store, mirror, SOURCES)).toMatchObject({ created: 4 });

    expect(mirror.notes.get("sheet-budget-0000")!.content).toContain("건너뜀 (읽기 실패)");
    expect(mirror.notes.get(ROADMAP)!.content).toContain("Ship it.");
    expect(store.cursor).toEqual(followingFrom("100"));
  });

  it("stops the run, and writes no placeholder, when Drive rate-limits a read", async () => {
    drive({ files: listing(), changes: noChanges, exports: { ...exports, [ROADMAP]: THROTTLED } });
    const mirror = fakeMirror();

    const failed = await syncDrive(context({ cursor: {} }, mirror, SOURCES)).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(DriveError);
    expect(mirror.notes.has(ROADMAP)).toBe(false);
  });

  it.each([
    ["a dropped connection", "list", "api"],
    ["a dropped connection to the token endpoint", "token", "token"],
  ] as const)("stops the run on %s outside a file read", async (_name, offline, during) => {
    drive({ files: listing(), changes: noChanges, exports, offline });
    const expired = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: offline === "token" ? 0 : NOW + 3_600_000 * 24 * 365, scope: "x" } });

    const failed = await syncDrive(context({ cursor: {} }, fakeMirror(), SOURCES, { login: expired })).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(NetworkError);
    expect((failed as InstanceType<typeof NetworkError>).during).toBe(during);
  });
});

describe("a lost sign-in", () => {
  it("asks the owner to sign in again when Google refuses the refresh token", async () => {
    drive({ files: listing(), changes: noChanges, exports });
    const expired = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: 0, scope: "x" } });

    const failed = await syncDrive(context({ cursor: {} }, fakeMirror(), SOURCES, { login: expired })).catch((e: unknown) => e);

    expect(failed).toBeInstanceOf(SigninRequiredError);
  });
});

describe("the folder walk", () => {
  const nested = (id: string) => ({ ...fixture<DriveFileLike>("files-page-2").files[0]!, id, parents: ["team-sub-folder-1"] });
  type DriveFileLike = { files: Array<Record<string, unknown>> };

  it("says unknown, not no, when the run's folder lookups run out before the walk finishes", async () => {
    const lookups: string[] = [];
    const getFile = async (id: string) => (lookups.push(id), { id, parents: id === "team-sub-folder-1" ? ["team-mid-folder-1"] : id === "team-mid-folder-1" ? [TEAM] : [] }) as never;
    const file = nested("pdf-contract-0000") as never;

    expect(await new Selector([{ kind: "folder", id: TEAM }], { getFile }, 1).matches(file)).toBe("unknown");
    expect(await new Selector([{ kind: "folder", id: TEAM }], { getFile }, 2).matches(file)).toBe("yes");
    expect(lookups).toEqual(["team-sub-folder-1", "team-sub-folder-1", "team-mid-folder-1"]);
  });

  it("looks a folder up once per run, however many files sit in it", async () => {
    let lookups = 0;
    const getFile = async (id: string) => (lookups++, { id, parents: ["team-folder-00001"] }) as never;
    const selector = new Selector([{ kind: "folder", id: TEAM }], { getFile }, 1);

    for (const id of ["a", "b", "c"]) expect(await selector.matches(nested(id) as never)).toBe("yes");
    expect(lookups).toBe(1);
  });
});
