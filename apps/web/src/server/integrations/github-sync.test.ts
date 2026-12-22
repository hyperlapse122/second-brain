import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GithubScope } from "../../shared/github.ts";
import { integrationItems, integrations, notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import { MAX_ITEMS_PER_RUN } from "./types.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { GH_APP_CLIENT_ID: "cid", GH_APP_CLIENT_SECRET: "cs", ENCRYPTION_KEY: "k" }, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("../domain/enrich.ts", () => ({ enrichNote: async () => undefined }));

const { searchQuery, syncGithub } = await import("./github.ts");
const { Mirror } = await import("./mirror.ts");

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse("2026-12-22T00:00:00Z");
const iso = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const person = (login: string) => ({ __typename: "User", login });
const bot = (login: string) => ({ __typename: "Bot", login });
const list = <T>(...nodes: T[]) => ({ nodes });
const comment = (author: unknown, body: string, at = NOW - 5 * HOUR) => ({ author, body, createdAt: iso(at) });
const REPO = { id: "R_1", nameWithOwner: "octo/hello" };

type Item = { id: string; updatedAt: string; __typename: string } & Record<string, unknown>;
const base = (id: string, updated: number) => ({ id, number: Number(id.replace(/\D/g, "")) || 1, title: `Title ${id}`, url: `https://github.com/octo/hello/issues/${id}`, body: `Body ${id}`, createdAt: iso(NOW - 48 * HOUR), updatedAt: iso(updated), author: person("ann"), repository: REPO, labels: list({ name: "bug" }) });
const issue = (id: string, updated = NOW - 2 * HOUR, over: Record<string, unknown> = {}): Item => ({ __typename: "Issue", ...base(id, updated), assignees: list(), issueState: "OPEN", issueReason: null, comments: list(), ...over });
const pull = (id: string, updated = NOW - 2 * HOUR, over: Record<string, unknown> = {}): Item => ({ __typename: "PullRequest", ...base(id, updated), assignees: list(), pullState: "OPEN", isDraft: false, reviewDecision: null, comments: list(), reviews: list(), ...over });
const discussion = (id: string, updated = NOW - 2 * HOUR, over: Record<string, unknown> = {}): Item => ({ __typename: "Discussion", ...base(id, updated), closed: false, isAnswered: null, category: { name: "Q&A" }, comments: list(), ...over });

/** What GitHub holds, answered the way its search does: by the time the index has, in pages, oldest update first. */
const world = { items: [] as Item[], indexed: new Map<string, string>(), unsearched: new Set<string>(), hiddenRepos: new Set<string>(), forbidden: false, installations: [{ id: 1, updated_at: "2026-12-01T00:00:00Z", repository_selection: "selected" }], installedRepos: 1, errors: [] as { type?: string; message: string }[] };

async function github(url: unknown, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (!headers.get("user-agent")) return new Response("Request forbidden by administrative rules", { status: 403 });
  if (String(url).includes("/user/installations/1/repositories")) return Response.json({ total_count: world.installedRepos });
  if (String(url).includes("/user/installations")) return Response.json({ installations: world.installations });
  const { variables: v } = JSON.parse(String(init?.body)) as { variables: { query?: string; type?: string; first: number; after: string | null; items: string[]; repos: string[] } };
  if (!v.query) {
    const items = v.items.map((id) => (world.hiddenRepos.has(REPO.id) || world.forbidden ? null : (world.items.find((i) => i.id === id) ?? null)));
    const errors = items.flatMap((item, i) => (item ? [] : [{ type: world.forbidden ? "FORBIDDEN" : "NOT_FOUND", message: "No such node", path: ["items", i] }]));
    return Response.json({ data: { items, repos: v.repos.map((id) => (world.hiddenRepos.has(id) ? null : REPO)) }, errors });
  }
  if (world.errors.length) return Response.json({ data: { search: { issueCount: 1, discussionCount: 0, pageInfo: { hasNextPage: true, endCursor: "x" }, nodes: [null] } }, errors: world.errors });
  const [, from, to] = /updated:(\S+)\.\.(\S+)/.exec(v.query)!;
  const time = (i: Item) => world.indexed.get(i.id) ?? i.updatedAt;
  const hits = world.items.filter((i) => !world.unsearched.has(i.id)).filter((i) => (i.__typename === "Discussion") === (v.type === "DISCUSSION") && time(i) >= from! && time(i) <= to!).sort((a, b) => time(a).localeCompare(time(b)));
  const start = Number(v.after ?? 0);
  const end = start + v.first;
  return Response.json({ data: { search: { issueCount: v.type === "DISCUSSION" ? 0 : hits.length, discussionCount: v.type === "DISCUSSION" ? hits.length : 0, pageInfo: { hasNextPage: end < hits.length, endCursor: String(Math.min(end, hits.length)) }, nodes: hits.slice(start, end) } } });
}

let store: ReturnType<typeof testDb>;
let cursor: Record<string, unknown>;

beforeEach(async () => {
  Object.assign(world, { items: [], indexed: new Map(), unsearched: new Set(), hiddenRepos: new Set(), forbidden: false, installedRepos: 1, errors: [] });
  vi.stubGlobal("fetch", vi.fn(github));
  store = testDb();
  state.db = store.db;
  cursor = {};
  await store.db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
  await store.db.insert(integrations).values({ id: "int_1", provider: "github", name: "g", workspaceId: "ws_1", secretEnc: "", status: "active", config: {}, cursor: {} });
});
afterEach(() => vi.unstubAllGlobals());

async function run(now = NOW, scope: GithubScope = { involvement: "mine", repos: ["octo"] }) {
  const integration = (await store.db.select().from(integrations))[0]!;
  const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: 9e15, scope: "" } });
  const outcome = await syncGithub({ integration, secret, config: { scope }, cursor, mirror: new Mirror(integration), now, saveCursor: async (c) => void (cursor = c), patchSecret: async (change) => change(secret) });
  cursor = outcome.cursor;
  return { created: outcome.created, updated: outcome.updated, removed: outcome.removed };
}

async function noteOf(externalId: string) {
  const item = await store.db.select().from(integrationItems).where(eq(integrationItems.externalId, externalId)).get();
  return item ? store.db.select().from(notes).where(eq(notes.id, item.noteId)).get() : undefined;
}
const mirrored = async () => (await store.db.select().from(integrationItems)).map((i) => i.externalId).sort();

describe("the note of an item", () => {
  it("tells a pull request's state, its reviews with their line comments, and what people said", async () => {
    world.items = [
      pull("P1", undefined, {
        pullState: "MERGED",
        reviewDecision: "APPROVED",
        assignees: list({ login: "me" }),
        body: "Adds a thing<!-- template hint -->",
        comments: list(comment(person("bob"), "Ship it", NOW - 3 * HOUR), comment(bot("ci"), "Coverage 91%"), comment(null, "From a deleted account")),
        reviews: list({ ...comment(person("eve"), ""), reviewState: "APPROVED", comments: list({ ...comment(person("eve"), "Rename this"), path: "src/a.ts" }) }),
      }),
    ];
    await run();
    const note = (await noteOf("P1"))!;
    expect(note).toMatchObject({ title: "Title P1 (octo/hello#1)", kind: "reference", source: "github", externalUrl: "https://github.com/octo/hello/issues/P1" });
    for (const part of ["MERGED · APPROVED", "@me", "bug", "Adds a thing", "@bob", "Ship it", "@eve", "src/a.ts", "Rename this", "@ghost"]) expect(note.content).toContain(part);
    for (const part of ["template hint", "Coverage"]) expect(note.content).not.toContain(part);
    expect(note.content.indexOf("Rename this")).toBeLessThan(note.content.indexOf("Ship it"));
  });

  it("marks the answer of a discussion and keeps its replies", async () => {
    world.items = [discussion("D1", undefined, { isAnswered: true, comments: list({ ...comment(person("bob"), "Use X"), isAnswer: true, replies: list(comment(person("ann"), "Thanks")) }) })];
    await run();
    const { content } = (await noteOf("D1"))!;
    for (const part of ["ANSWERED", "Q&A", "ANSWER", "Use X", "Thanks"]) expect(content).toContain(part);
  });

  it("makes no note of what only bots said, and one once a person joins", async () => {
    world.items = [pull("P1", undefined, { author: bot("renovate"), comments: list(comment(bot("ci"), "ok")) }), pull("P2", undefined, { author: bot("copilot"), comments: list(comment(person("ann"), "Nice")) })];
    await run();
    expect(await mirrored()).toEqual(["P2"]);
  });
});

describe("keeping up", () => {
  it("imports a backlog over several runs and then writes nothing more", async () => {
    world.items = Array.from({ length: 23 }, (_, i) => (i % 3 ? issue(`I${i}`, NOW - (40 - i) * HOUR) : discussion(`D${i}`, NOW - (40 - i) * HOUR)));
    expect((await run()).created).toBe(MAX_ITEMS_PER_RUN);
    expect((await run(NOW + MINUTE)).created).toBe(MAX_ITEMS_PER_RUN);
    expect((await run(NOW + 2 * MINUTE)).created).toBe(3);
    expect(await run(NOW + 3 * MINUTE)).toEqual({ created: 0, updated: 0, removed: 0 });
    expect(await mirrored()).toHaveLength(23);
  });

  it("passes more items than a page holds that were all updated in the same second", async () => {
    world.items = [...Array.from({ length: 60 }, (_, i) => issue(`I${i}`, NOW - 5 * HOUR)), issue("I99", NOW - 4 * HOUR)];
    for (let i = 0; i < 8; i++) await run(NOW + i * MINUTE);
    expect(await mirrored()).toHaveLength(61);
  });

  it("passes a single second that holds more items than a run can read", async () => {
    world.items = [...Array.from({ length: 130 }, (_, i) => issue(`I${i}`, NOW - 5 * HOUR)), issue("I999", NOW - 4 * HOUR)];
    for (let i = 0; i < 40; i++) await run(NOW + i * MINUTE);
    expect(await mirrored()).toHaveLength(131);
  });

  it("misses nothing when an item leaves the window between two pages", async () => {
    world.items = Array.from({ length: 60 }, (_, i) => issue(`I${i}`, NOW - (100 - i) * HOUR, { author: bot("b") }));
    world.items[25] = issue("I25", NOW - 75 * HOUR);
    const moved = world.items[0]!;
    vi.stubGlobal("fetch", vi.fn(async (url: unknown, init?: RequestInit) => {
      const answer = await github(url, init);
      if (String(init?.body).includes('"first"')) moved.updatedAt = iso(NOW);
      return answer;
    }));
    await run();
    await run(NOW + MINUTE);
    expect(await mirrored()).toEqual(["I25"]);
  });

  it("waits until a new item is quiet", async () => {
    world.items = [issue("I1", NOW - 10 * MINUTE)];
    expect((await run()).created).toBe(0);
    expect((await run(NOW + 25 * MINUTE)).created).toBe(1);
  });

  it("updates a note in place when its item closes", async () => {
    world.items = [issue("I1")];
    await run();
    const before = (await noteOf("I1"))!;
    world.items = [issue("I1", NOW + 10 * MINUTE, { issueState: "CLOSED", issueReason: "COMPLETED" })];
    expect(await run(NOW + 45 * MINUTE)).toMatchObject({ created: 0, updated: 1 });
    const after = (await noteOf("I1"))!;
    expect(after).toMatchObject({ id: before.id, status: "canonical" });
    expect(after.content).toContain("CLOSED · COMPLETED");
  });

  it("does not rewrite a note when only a bot commented", async () => {
    world.items = [issue("I1")];
    await run();
    world.items = [issue("I1", NOW, { comments: list(comment(bot("stale"), "This is stale", NOW)) })];
    expect(await run(NOW + HOUR)).toMatchObject({ created: 0, updated: 0 });
  });

  it("does not skip ahead when the index lists quiet items by older updates than they show", async () => {
    world.items = Array.from({ length: 41 }, (_, i) => issue(`I${i}`, NOW - (60 - i) * HOUR));
    for (const [i, hours] of [[40, 100], [39, 59], [38, 45]]) world.indexed.set(`I${i}`, iso(NOW - hours! * HOUR));
    for (let i = 0; i < 8; i++) await run(NOW + i * 10 * MINUTE);
    expect(await mirrored()).toHaveLength(41);
  });

  it("keeps a bot's pull request current after the only person's comment is gone", async () => {
    world.items = [pull("P1", undefined, { author: bot("renovate"), comments: list(comment(person("ann"), "Hold this")) })];
    await run();
    world.items = [pull("P1", NOW, { author: bot("renovate"), pullState: "MERGED" })];
    expect((await run(NOW + HOUR)).updated).toBe(1);
    const { content } = (await noteOf("P1"))!;
    expect(content).toContain("MERGED");
    expect(content).not.toContain("Hold this");
  });

  it("reads the past again when the app gains a repository", async () => {
    await run();
    world.items = [issue("I1", NOW - 50 * HOUR)];
    expect((await run(NOW + MINUTE)).created).toBe(0);
    world.installedRepos = 2;
    expect((await run(NOW + 2 * MINUTE)).created).toBe(1);
  });

  it("still updates the note of an item that no longer involves the account", async () => {
    world.items = [pull("P1")];
    await run();
    world.items = [pull("P1", NOW, { pullState: "MERGED" })];
    world.unsearched.add("P1");
    expect((await run(NOW + HOUR)).updated).toBe(1);
    expect((await noteOf("P1"))!.content).toContain("MERGED");
  });

  it("fails without moving on when GitHub's answer is incomplete", async () => {
    world.items = [issue("I1")];
    world.errors = [{ message: "Something went wrong while executing your query" }];
    await expect(run()).rejects.toThrow(/Something went wrong/);
    world.errors = [];
    expect((await run()).created).toBe(1);
  });

  it("starts over when the scope changes, without a second note for what it has", async () => {
    world.items = [issue("I1", NOW - 50 * HOUR)];
    await run();
    world.items.push(issue("I2", NOW - 60 * HOUR));
    expect((await run(NOW + MINUTE)).created).toBe(0);
    expect((await run(NOW + 2 * MINUTE, { involvement: "all", repos: ["octo"] })).created).toBe(1);
    expect(await mirrored()).toEqual(["I1", "I2"]);
  });
});

it("asks GitHub nothing for a row that names no owner", async () => {
  await expect(run(NOW, { involvement: "mine", repos: [] })).rejects.toThrow(/조직이나 계정/);
  expect(fetch).not.toHaveBeenCalled();
});

describe("notes of an owner that is no longer picked", () => {
  const OTHER: GithubScope = { involvement: "mine", repos: ["acme", "octo/other"] };
  beforeEach(async () => {
    world.items = [issue("I1")];
    await run();
    world.unsearched.add("I1");
  });

  it("stop updating, and catch up when the owner is picked again", async () => {
    world.items = [issue("I1", NOW, { issueState: "CLOSED" })];

    expect((await run(NOW + HOUR, OTHER)).updated).toBe(0);
    expect((await noteOf("I1"))!).toMatchObject({ status: "canonical", content: expect.stringContaining("OPEN") });

    expect((await run(NOW + 2 * HOUR, { involvement: "mine", repos: ["Octo/Hello"] })).updated).toBe(1);
    expect((await noteOf("I1"))!.content).toContain("CLOSED");
  });

  it("stay as they are when the item is deleted", async () => {
    world.items = [];

    expect((await run(NOW + HOUR, OTHER)).removed).toBe(0);
    expect((await noteOf("I1"))!.status).toBe("canonical");
  });
});

describe("items GitHub no longer shows", () => {
  it("leaves notes alone when the app may no longer read issues", async () => {
    world.items = [issue("I1")];
    await run();
    world.forbidden = true;
    world.unsearched.add("I1");
    expect((await run(NOW + HOUR)).removed).toBe(0);
    expect((await noteOf("I1"))!.status).toBe("canonical");
  });

  it("deprecates the note of a deleted item and restores it when the item is back", async () => {
    world.items = [issue("I1")];
    await run();
    const kept = world.items;
    world.items = [];
    expect((await run(NOW + HOUR)).removed).toBe(1);
    expect((await noteOf("I1"))!.status).toBe("deprecated");
    world.items = kept;
    await run(NOW + 8 * 24 * HOUR);
    expect((await noteOf("I1"))!.status).toBe("canonical");
  });

  it("leaves notes alone when the whole repository is out of sight", async () => {
    world.items = [issue("I1")];
    await run();
    world.hiddenRepos.add(REPO.id);
    expect((await run(NOW + HOUR)).removed).toBe(0);
    expect((await noteOf("I1"))!.status).toBe("canonical");
  });
});

/** The strings GitHub's live search was checked to accept; its discussion search returns nothing for a query with `OR`. */
describe("searchQuery", () => {
  const between = ["2026-12-01T00:00:00Z", "2026-12-02T00:00:00Z"] as const;
  const tail = "updated:2026-12-01T00:00:00Z..2026-12-02T00:00:00Z sort:updated-asc";

  it("asks for what involves the account, review requests included", () => {
    expect(searchQuery("issues", { involvement: "mine", repos: ["acme"] }, ...between)).toBe(`(user:acme) (involves:@me OR review-requested:@me) ${tail}`);
    expect(searchQuery("discussions", { involvement: "mine", repos: ["acme"] }, ...between)).toBe(`user:acme involves:@me ${tail}`);
  });

  it("joins owners and repositories the way each search understands", () => {
    const scope: GithubScope = { involvement: "all", repos: ["octo/hello", "acme"] };
    expect(searchQuery("issues", scope, ...between)).toBe(`(repo:octo/hello OR user:acme) ${tail}`);
    expect(searchQuery("discussions", scope, ...between)).toBe(`repo:octo/hello user:acme ${tail}`);
  });
});
