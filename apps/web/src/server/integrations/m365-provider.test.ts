import { afterEach, describe, expect, it, vi } from "vitest";
import type { Integration } from "../db/schema.ts";
import { SigninRequiredError } from "./oauth.ts";
import type { SyncContext, SyncOutcome } from "./types.ts";

const chats = vi.hoisted(() => ({ run: async (_ctx: unknown): Promise<SyncOutcome> => ({ cursor: {}, created: 0, updated: 0, removed: 0 }) }));
vi.mock("./teams.ts", () => ({ syncChats: (ctx: unknown) => chats.run(ctx) }));
vi.mock("./outlook-calendar.ts", () => ({ syncCalendar: async () => ({ cursor: {}, created: 0, updated: 0, removed: 0 }) }));
vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));

const { provider } = await import("./m365.ts");

const grant = (scope: string) => JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: Date.now() + 3_600_000, scope } });
const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: Date.now() + 3_600_000, scope: "User.Read Mail.Read Chat.Read Calendars.Read" } });
const config = { tenantId: "7b5f3fb3-fa67-4870-aa34-d9dfa4e18bad", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79" };
const NOW = Date.parse("2026-12-02T00:00:00Z");

/** Graph with an empty inbox, or one that refuses the mailbox outright. */
function graph(inbox: "empty" | "refused") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => (inbox === "empty" ? Response.json({ value: [] }) : Response.json({ error: { code: "ErrorInternal" } }, { status: 500 }))),
  );
}

function run(store: { cursor: Record<string, unknown> }, stored = secret) {
  const sources: string[] = [];
  const mirror = {
    forSource: (source: string) => (sources.push(source), { source, has: async () => false, stalest: async () => [] }),
  };
  const ctx: SyncContext = {
    integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
    secret: stored,
    config,
    cursor: store.cursor,
    mirror: mirror as never,
    now: NOW,
    patchSecret: async () => stored,
    saveCursor: async (cursor) => void (store.cursor = cursor),
  };
  return { sources, outcome: provider.sync(ctx) };
}

afterEach(() => vi.unstubAllGlobals());

describe("one Microsoft 365 sign-in feeding mail and Teams chats", () => {
  it("runs both parts, each with its own cursor and its own note source", async () => {
    graph("empty");
    let seen: { cursor: unknown; source: unknown } | undefined;
    chats.run = async (ctx) => {
      const c = ctx as { cursor: unknown; mirror: { source: string } };
      seen = { cursor: c.cursor, source: c.mirror.source };
      return { cursor: { since: "2026-12-01T00:00:00.000Z", chats: {} }, created: 2, updated: 1, removed: 0 };
    };
    const store = { cursor: { mail: { since: "2026-12-01T00:00:00Z", atSince: [], ids: "immutable" }, chat: { since: "2026-11-30T00:00:00.000Z", chats: {} } } as Record<string, unknown> };
    const { sources, outcome } = run(store);

    expect(await outcome).toEqual({
      cursor: { mail: { since: "2026-12-01T00:00:00Z", atSince: [], ids: "immutable" }, chat: { since: "2026-12-01T00:00:00.000Z", chats: {} }, calendar: {} },
      created: 2,
      updated: 1,
      removed: 0,
    });
    expect(sources).toEqual(["m365", "teams", "outlook-calendar"]);
    expect(seen).toEqual({ cursor: { since: "2026-11-30T00:00:00.000Z", chats: {} }, source: "teams" });
  });

  it("still syncs chats when the mailbox fails, keeps their position, and fails the run with the mail error", async () => {
    graph("refused");
    chats.run = async () => ({ cursor: { since: "2026-12-01T00:00:00.000Z", chats: {} }, created: 1, updated: 0, removed: 0 });
    const store = { cursor: {} as Record<string, unknown> };
    const { outcome } = run(store);

    await expect(outcome).rejects.toThrow(/500/);
    expect(store.cursor.chat).toEqual({ since: "2026-12-01T00:00:00.000Z", chats: {} });
    expect(store.cursor.mail).toEqual({});
  });

  it("reports a lost sign-in before any other failure, so the row asks the owner to sign in", async () => {
    graph("refused");
    chats.run = async () => {
      throw new SigninRequiredError("Microsoft 로그인이 필요합니다.");
    };
    await expect(run({ cursor: {} }).outcome).rejects.toBeInstanceOf(SigninRequiredError);
  });
});

describe("a sign-in that never consented to some part's Graph scope", () => {
  it("syncs mail, and fails with a message naming Teams 채팅 and 일정 that is not a lost sign-in", async () => {
    graph("empty");
    let chatRan = false;
    chats.run = async () => ((chatRan = true), { cursor: {}, created: 0, updated: 0, removed: 0 });
    const store = { cursor: {} as Record<string, unknown> };
    const { sources, outcome } = run(store, grant("User.Read Mail.Read"));

    const error = await outcome.then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SigninRequiredError);
    expect((error as Error).message).toMatch(/Teams 채팅.*다시 로그인/);
    expect((error as Error).message).toMatch(/일정.*다시 로그인/);
    expect((error as Error).message).not.toMatch(/메일/);
    expect(chatRan).toBe(false);
    expect(sources).toEqual(["m365"]);
    expect(store.cursor.mail).toBeDefined();
    expect(store.cursor.chat).toEqual({});
  });

  it("names a single missing part alone, and syncs every part of a full sign-in", async () => {
    graph("empty");
    await expect(run({ cursor: {} }, grant("User.Read Mail.Read Chat.Read")).outcome).rejects.toThrow(/^이 Microsoft 365 로그인에는 일정 읽기/);
    const { sources, outcome } = run({ cursor: {} });
    await outcome;
    expect(sources).toEqual(["m365", "teams", "outlook-calendar"]);
  });

  it("keeps Graph's refusal of a consented part, naming the part, instead of asking to sign in again", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "ErrorAccessDenied" } }, { status: 403 })));
    const failure = await run({ cursor: {} }).outcome.catch((e: unknown) => e);
    expect(String(failure)).toMatch(/메일: Microsoft Graph answered 403 ErrorAccessDenied/);
    expect(String(failure)).not.toMatch(/다시 로그인/);
  });

  it("does not refresh a valid token because a scope is missing", async () => {
    graph("empty");
    await run({ cursor: {} }, grant("User.Read Mail.Read")).outcome.catch(() => undefined);
    const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(urls.some((u) => u.includes("login.microsoftonline.com"))).toBe(false);
  });
});

describe("a cursor from before mail and chats shared a row", () => {
  it("resumes mail where the flat cursor left it and starts chats fresh", async () => {
    graph("empty");
    let chatCursor: unknown;
    chats.run = async (ctx) => {
      chatCursor = (ctx as { cursor: unknown }).cursor;
      return { cursor: { since: "2026-12-01T00:00:00.000Z", chats: {} }, created: 0, updated: 0, removed: 0 };
    };
    const flat = { since: "2026-12-01T12:00:00Z", atSince: ["x"], ids: "immutable" };
    const outcome = await run({ cursor: { ...flat } }).outcome;
    expect(outcome.cursor.mail).toEqual(flat);
    expect(chatCursor).toEqual({});
  });
});
