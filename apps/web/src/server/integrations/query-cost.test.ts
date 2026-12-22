import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { integrationItems, integrations, notes, workspaces, type Integration } from "../db/schema.ts";
import { queriesSpent, withQueryBudget } from "../db/query-budget.ts";
import { testDb } from "../db/test-sqlite.ts";
import type { MirrorItem } from "./mirror.ts";
import { MAIL_QUERIES, QUERIES } from "./query-cost.ts";
import { MAX_ITEMS_PER_RUN, type Provider, type SyncContext } from "./types.ts";

/**
 * Each provider's `sync` runs here against a real schema, real mirror, and real note writes, in the shape of its worst
 * run (every item cap reached, every removal and deletion check spent), and must stay within its `maxQueries`. Note
 * enrichment lands after the run, so it is added from the outcome; `domain/enrich-cost.test.ts` holds its cost.
 */
const state = vi.hoisted(() => ({ db: undefined as unknown, server: undefined as undefined | ((command: string) => unknown) }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "k", GH_APP_CLIENT_ID: "cid", GH_APP_CLIENT_SECRET: "cs" }, waitUntil: () => undefined }));
vi.mock("cloudflare:sockets", () => ({
  connect: () => ({ readable: { getReader: () => ({ read: async () => ({ done: true }) }) }, writable: { getWriter: () => ({ write: async () => undefined }) }, opened: Promise.resolve(), close: async () => undefined }),
}));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("../domain/enrich.ts", () => ({ enrichNote: async () => undefined }));
vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}), llmSummarizer: () => undefined, decisionModel: () => undefined }));
vi.mock("./mail/pipeline.ts", () => ({
  parseMail: async (raw: Uint8Array | string) => ({ messageId: `<${typeof raw === "string" ? raw : new TextDecoder().decode(raw)}>`, headers: [], attachments: [] }),
  captureMail: async () => ({ title: "t", content: "c", original: "o", tags: ["email"], sentAt: null }),
}));
vi.mock("./imap-protocol.ts", async (original) => {
  const protocol = await original<typeof import("./imap-protocol.ts")>();
  class FakeSession extends protocol.ImapSession {
    constructor() {
      super({ read: async () => undefined, write: async () => undefined, close: async () => undefined });
      this.command = async (command: string) => state.server!(command) as never;
    }
    override greeting = async () => undefined;
    override login = async () => undefined;
    override logout = async () => undefined;
  }
  return { ...protocol, ImapSession: FakeSession };
});

const { provider: notion } = await import("./notion.ts");
const { provider: ical } = await import("./ical.ts");
const { provider: imap } = await import("./imap.ts");
const { provider: m365 } = await import("./m365.ts");
const { provider: google } = await import("./google.ts");
const { provider: github } = await import("./github.ts");
const { Mirror } = await import("./mirror.ts");

const NOW = Date.parse("2026-12-10T00:00:00Z");
const DAY = 86_400_000;
const ok = <T>(untagged: string[] = []) => ({ status: "OK", text: "OK", untagged: untagged.map((text) => ({ text, literals: [] })) }) as T;

let store: ReturnType<typeof testDb>;

/** A row of `provider` with its mirror, as `runSync` hands one to the provider. */
async function row(providerName: Integration["provider"]) {
  store = testDb();
  state.db = store.db;
  await store.db.insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
  await store.db.insert(integrations).values({ id: "int_1", provider: providerName, name: providerName, workspaceId: "ws_1", secretEnc: "", status: "active", config: {}, cursor: {} });
  const integration = (await store.db.select().from(integrations))[0]!;
  return { integration, mirror: new Mirror(integration) };
}

const seed = async (mirror: InstanceType<typeof Mirror>, items: Array<Partial<MirrorItem> & { externalId: string }>) => {
  for (const item of items) await mirror.upsert({ version: "old", title: "old", content: "old", ...item }, NOW - DAY);
};

/** Runs `provider.sync` once and returns what it spent, with the enrichment its writes schedule. */
async function worst(provider: Provider, ctx: Omit<SyncContext, "now" | "saveCursor" | "patchSecret">) {
  let saved: Record<string, unknown> = ctx.cursor;
  return withQueryBudget(async () => {
    const outcome = await provider.sync({ ...ctx, now: NOW, saveCursor: async (c) => void (saved = c), patchSecret: async (change) => change("") });
    return { outcome, saved, spent: queriesSpent() + QUERIES.enrichment * (outcome.created + outcome.updated) };
  });
}

beforeEach(() => {
  state.server = undefined;
  vi.unstubAllGlobals();
});

describe("the pieces a provider's cost is built from", () => {
  it("each mirror write stays within its declared queries", async () => {
    const { mirror } = await row("notion");
    const spent = async (job: () => Promise<unknown>) => withQueryBudget(async () => (await job(), queriesSpent()));
    const full = { title: "t", content: "c", dueAt: 5, tags: ["x"], externalUrl: "http://x", original: "o" };

    expect(await spent(() => mirror.upsert({ externalId: "a", version: "1", ...full }, 10))).toBeLessThanOrEqual(QUERIES.created - QUERIES.enrichment);
    expect(await spent(() => mirror.upsert({ externalId: "a", version: "2", ...full, dueAt: 6 }, 10))).toBeLessThanOrEqual(QUERIES.updated - QUERIES.enrichment);
    expect(await spent(() => mirror.recordPresence("a", { state: "gone" }, 10))).toBeLessThanOrEqual(QUERIES.presence);
    expect(await spent(() => mirror.recordPresence("a", { state: "present", at: { url: "http://y", locator: {} } }, 10))).toBeLessThanOrEqual(QUERIES.presence);
    expect(await spent(() => mirror.remove("a"))).toBeLessThanOrEqual(QUERIES.removed);

    await mirror.upsert({ externalId: "b", version: "1", title: "t", content: "c" }, 10);
    const [item] = await store.db.select().from(integrationItems).where(eq(integrationItems.externalId, "b"));
    await store.db.update(notes).set({ deletedAt: 1 }).where(eq(notes.id, item!.noteId));
    expect(await withQueryBudget(async () => ((await mirror.upsert({ externalId: "b", version: "2", title: "t", content: "c" }, 10)) === "tombstone" ? queriesSpent() : -1))).toBeLessThanOrEqual(QUERIES.tombstone);
  });
});

describe("notion", () => {
  it("a run that updates and removes the most pages it may stays within maxQueries", async () => {
    const { integration, mirror } = await row("notion");
    const edited = "2026-12-09T00:00:00.000Z";
    const page = (id: string) => ({ id, url: `https://notion.so/${id}`, last_edited_time: edited, created_time: "2026-11-01T00:00:00.000Z", properties: {} });
    const live = Array.from({ length: MAX_ITEMS_PER_RUN + 2 }, (_, i) => page(`live-${i}`));
    await seed(mirror, [...live.slice(0, MAX_ITEMS_PER_RUN).map((p) => ({ externalId: p.id })), ...Array.from({ length: 12 }, (_, i) => ({ externalId: `gone-${i}` }))]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input));
        if (url.pathname === "/v1/search") return Response.json({ results: live, has_more: false, next_cursor: null });
        if (url.pathname.startsWith("/v1/pages/")) return new Response("{}", { status: 404 });
        return Response.json({ results: [] });
      }),
    );

    const { outcome, spent } = await worst(notion, { integration, secret: "token", config: {}, cursor: {}, mirror });

    expect(outcome).toMatchObject({ updated: MAX_ITEMS_PER_RUN, removed: 10 });
    expect(spent).toBeLessThanOrEqual(notion.maxQueries);
  });

  it("counts a page whose note is gone toward the item cap", async () => {
    const { integration, mirror } = await row("notion");
    const page = (id: string) => ({ id, url: `https://notion.so/${id}`, last_edited_time: "2026-12-09T00:00:00.000Z", created_time: "2026-11-01T00:00:00.000Z", properties: {} });
    const pages = Array.from({ length: 30 }, (_, i) => page(`p-${i}`));
    await seed(mirror, pages.map((p) => ({ externalId: p.id })));
    await store.db.update(notes).set({ deletedAt: 1 });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => (new URL(String(input)).pathname === "/v1/search" ? Response.json({ results: pages, has_more: false, next_cursor: null }) : Response.json({ results: [] }))));

    const { outcome, spent } = await worst(notion, { integration, secret: "token", config: {}, cursor: {}, mirror });

    expect(outcome).toMatchObject({ created: 0, updated: 0 });
    expect(spent).toBeLessThanOrEqual(QUERIES.read + MAX_ITEMS_PER_RUN * QUERIES.tombstone);
    expect(spent).toBeLessThanOrEqual(notion.maxQueries);
  });
});

describe("ical", () => {
  it("a run that updates and removes the most events it may stays within maxQueries", async () => {
    const { integration, mirror } = await row("ical");
    const feed = (summary: string) =>
      [
        "BEGIN:VCALENDAR",
        "VERSION:2.0",
        "PRODID:-//t//t//EN",
        ...Array.from({ length: 12 }, (_, i) => ["BEGIN:VEVENT", `UID:e${i}@x`, "DTSTAMP:20261201T000000Z", `DTSTART:202612${11 + (i % 5)}T${String(i).padStart(2, "0")}0000Z`, `SUMMARY:${summary} ${i}`, "END:VEVENT"].join("\r\n")),
        "END:VCALENDAR",
      ].join("\r\n");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(feed("first"))));
    await withQueryBudget(() => ical.sync({ integration, secret: "https://example.com/a.ics", config: {}, cursor: {}, mirror, now: NOW, saveCursor: async () => undefined, patchSecret: async (c) => c("") }));
    await seed(mirror, Array.from({ length: 12 }, (_, i) => ({ externalId: `doomed-${i}|${NOW + DAY}` })));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(feed("second"))));

    const { outcome, spent } = await worst(ical, { integration, secret: "https://example.com/a.ics", config: {}, cursor: {}, mirror });

    expect(outcome).toMatchObject({ updated: MAX_ITEMS_PER_RUN, removed: 10 });
    expect(spent).toBeLessThanOrEqual(ical.maxQueries);
  });
});

/** An IMAP server holding mailbox `INBOX` with these UIDs; every mail the brain mirrored earlier is gone from it. */
function imapServer(uids: number[]) {
  return (command: string) => {
    if (/^EXAMINE "INBOX"$/.test(command)) return ok(["* OK [UIDVALIDITY 7] UIDs valid"]);
    if (command === 'LIST "" "*"') return ok(['* LIST (\\HasNoChildren) "/" "INBOX"']);
    if (/^UID SEARCH UID \d+:\* SINCE /.test(command)) return ok([`* SEARCH ${uids.join(" ")}`]);
    if (/^UID SEARCH /.test(command)) return ok(["* SEARCH"]);
    const fetch = /^UID FETCH (\d+) /.exec(command);
    if (fetch) return { status: "OK", text: "OK", untagged: [{ text: `* 1 FETCH (UID ${fetch[1]} BODY[] {0}`, literals: [new TextEncoder().encode(`new-${fetch[1]}@x`)] }] };
    throw new Error(`unexpected ${command}`);
  };
}

describe("imap", () => {
  it("a run that mirrors ten new mails and checks twenty for deletion stays within maxQueries", async () => {
    const { integration, mirror } = await row("imap");
    await seed(mirror, Array.from({ length: 20 }, (_, i) => ({ externalId: `<old-${i}@x>`, locator: { mailbox: "INBOX", uidValidity: 7, uid: 500 + i } })));
    state.server = imapServer(Array.from({ length: 12 }, (_, i) => i + 1));

    const { outcome, spent } = await worst(imap, { integration, secret: "pw", config: { host: "imap.example.com", port: 993, username: "me" }, cursor: { uidValidity: 7, lastUid: 0 }, mirror });

    expect(outcome).toMatchObject({ created: MAX_ITEMS_PER_RUN, removed: 20 });
    expect(spent).toBeLessThanOrEqual(imap.maxQueries);
    expect(imap.maxQueries).toBe(MAIL_QUERIES);
  });
});

describe("m365", () => {
  it("a run that does the most mail, chat, and calendar work it may stays within maxQueries", async () => {
    const { integration, mirror } = await row("m365");
    const mail = mirror.forSource("m365");
    const teams = mirror.forSource("teams");
    const calendar = mirror.forSource("outlook-calendar");

    // Mail: ten new messages, and twenty mirrored ones Graph no longer has.
    await seed(mail, Array.from({ length: 20 }, (_, i) => ({ externalId: `<old-${i}@x>`, locator: { id: `old-${i}` } })));
    const messages = Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, internetMessageId: `<m${i}@x>`, receivedDateTime: `2026-12-05T00:00:${String(i).padStart(2, "0")}Z` }));

    // Chat: one chat with fifteen changed days, ten of them already mirrored under an older version.
    const dayOf = (i: number) => new Date(Date.UTC(2026, 10, 20 + i, 3));
    const chatMessages = Array.from({ length: 15 }, (_, i) => ({ id: `c${i}`, messageType: "message", createdDateTime: dayOf(i).toISOString(), lastModifiedDateTime: dayOf(i).toISOString(), from: { user: { displayName: "Ann" } }, body: { contentType: "text", content: `hello ${i}` } }));
    await seed(teams, Array.from({ length: 10 }, (_, i) => ({ externalId: `teams:chat-1:${dayOf(i).toISOString().slice(0, 10)}`, locator: { chatId: "chat-1" } })));
    const chat = { id: "chat-1", chatType: "group", topic: "t", members: [], lastMessagePreview: { createdDateTime: dayOf(14).toISOString() } };

    // Calendar: twelve events, ten already mirrored under an older version, and ten mirrored ones that are gone.
    const start = (i: number) => `2026-12-1${i % 10}T0${i % 10}:00:00.0000000`;
    const events = Array.from({ length: 12 }, (_, i) => ({ id: `ev${i}`, subject: `event ${i}`, start: { dateTime: start(i) }, end: { dateTime: start(i) }, changeKey: "new" }));
    await seed(calendar, [
      ...events.slice(0, 10).map((e) => ({ externalId: `outlook:${e.id}|${Date.parse(`${e.start.dateTime.slice(0, 19)}Z`)}`, dueAt: NOW + DAY })),
      ...Array.from({ length: 10 }, (_, i) => ({ externalId: `outlook:gone-${i}|${NOW + 2 * DAY}`, dueAt: NOW + 2 * DAY })),
    ]);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = decodeURIComponent(String(input));
        if (url.includes("/mailFolders/inbox/messages")) return Response.json({ value: messages });
        if (/\/me\/messages\/m\d+\/\$value/.test(url)) return new Response("MIME");
        if (url.includes("/me/messages/")) return new Response("{}", { status: 404 });
        if (url.includes("/me/chats")) return Response.json({ value: [chat] });
        if (url.includes("/chats/chat-1/messages")) {
          const gt = /lastModifiedDateTime gt (\S+)/.exec(url)?.[1];
          const lt = /createdDateTime lt (\S+)/.exec(url)?.[1];
          return Response.json({ value: chatMessages.filter((m) => (gt ? m.lastModifiedDateTime > gt : lt ? m.createdDateTime < lt : true)) });
        }
        if (url.includes("/calendarView")) return Response.json({ value: events });
        return new Response("{}", { status: 404 });
      }),
    );
    const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: NOW + 3_600_000 * 24 * 365, scope: "User.Read Mail.Read Chat.Read Calendars.Read" } });
    const config = { tenantId: "7b5f3fb3-fa67-4870-aa34-d9dfa4e18bad", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79", upn: "me@x.com", chat: { triage: { mode: "all" } } };
    const cursor = { mail: { since: "2026-12-01T00:00:00Z", atSince: [], ids: "immutable" }, chat: { since: "2026-11-01T00:00:00.000Z", chats: {} } };

    const { outcome, spent } = await worst(m365, { integration, secret, config, cursor, mirror });

    // Ten mails, ten chat days (the cap holds inside one chat), ten calendar updates, and every removal and check.
    expect(outcome.created).toBe(MAX_ITEMS_PER_RUN);
    expect(outcome.updated).toBe(2 * MAX_ITEMS_PER_RUN);
    expect(outcome.removed).toBe(30);
    expect(spent).toBeLessThanOrEqual(m365.maxQueries);
    // The five chat days the run did not reach stay ahead of the chat's mark, and the chat is marked unfinished.
    expect(outcome.cursor.chat).toEqual({ since: "2026-11-01T00:00:00.000Z", chats: { "chat-1": dayOf(9).toISOString() }, cut: ["chat-1"] });
  });
});

describe("github", () => {
  it("a run that reads every page, updates ten notes, and finds ten items gone stays within maxQueries", async () => {
    const { integration, mirror } = await row("github");
    const updatedAt = (i: number) => new Date(NOW - 5 * DAY + i * 1000).toISOString().replace(".000", "");
    const issue = (i: number) => ({ __typename: "Issue", id: `I${i}`, number: i, title: "t", url: "https://github.com/o/r/issues/1", body: "b", createdAt: updatedAt(0), updatedAt: updatedAt(i), author: { __typename: "User", login: "a" }, repository: { id: "R", nameWithOwner: "o/r" }, labels: { nodes: [] }, assignees: { nodes: [] }, issueState: "OPEN", issueReason: null, comments: { nodes: [] } });
    const bots = (i: number) => ({ ...issue(i), author: { __typename: "Bot", login: "b" } });
    await seed(mirror, [...Array.from({ length: 10 }, (_, i) => ({ externalId: `gone-${i}`, locator: { repo: "R" } })), ...Array.from({ length: 10 }, (_, i) => ({ externalId: `I${75 + i}`, locator: { repo: "R" } }))]);
    let page = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown, init?: RequestInit) => {
        if (String(url).includes("/user/installations")) return Response.json({ installations: [] });
        const { variables } = JSON.parse(String(init?.body)) as { variables: { query?: string; items?: string[]; repos?: string[] } };
        if (!variables.query) return Response.json({ data: { items: variables.items!.map(() => null), repos: variables.repos!.map((id) => ({ id, nameWithOwner: "o/r" })) } });
        const from = 25 * page++;
        return Response.json({ data: { search: { issueCount: 100, discussionCount: 0, pageInfo: { hasNextPage: page < 4, endCursor: "c" }, nodes: Array.from({ length: 25 }, (_, i) => (from < 75 ? bots(from + i) : issue(from + i))) } } });
      }),
    );
    const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: NOW + 365 * DAY, scope: "" } });

    const { outcome, spent } = await worst(github, { integration, secret, config: { scope: { involvement: "mine", repos: ["o"] } }, cursor: {}, mirror });

    expect(page).toBe(4);
    expect(outcome).toMatchObject({ updated: MAX_ITEMS_PER_RUN, removed: 10 });
    expect(spent).toBeLessThanOrEqual(github.maxQueries);
  });
});

describe("the declared worst cases", () => {
  it("add up as derived in query-cost.ts and the provider comments, MIP session and per-part token refreshes included", () => {
    expect(MAIL_QUERIES).toBe(312);
    expect({ github: github.maxQueries, google: google.maxQueries, ical: ical.maxQueries, notion: notion.maxQueries, imap: imap.maxQueries, m365: m365.maxQueries }).toEqual({ github: 247, google: 291, ical: 211, notion: 211, imap: 312, m365: 745 });
  });
});
