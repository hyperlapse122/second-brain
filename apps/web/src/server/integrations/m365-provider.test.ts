import { afterEach, describe, expect, it, vi } from "vitest";
import type { Integration } from "../db/schema.ts";
import { SigninRequiredError } from "./m365-auth.ts";
import type { SyncContext, SyncOutcome } from "./types.ts";

const chats = vi.hoisted(() => ({ run: async (_ctx: unknown): Promise<SyncOutcome> => ({ cursor: {}, created: 0, updated: 0, removed: 0 }) }));
vi.mock("./teams.ts", () => ({ syncChats: (ctx: unknown) => chats.run(ctx) }));
vi.mock("./outlook-calendar.ts", () => ({ syncCalendar: async () => ({ cursor: {}, created: 0, updated: 0, removed: 0 }) }));
vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));

const { provider } = await import("./m365.ts");

const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: Date.now() + 3_600_000, scope: "User.Read Mail.Read Chat.Read Calendars.Read" } });
const config = { tenantId: "7b5f3fb3-fa67-4870-aa34-d9dfa4e18bad", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79" };
const NOW = Date.parse("2026-12-02T00:00:00Z");

/** Graph with an empty inbox, or one that refuses the mailbox outright. */
function graph(inbox: "empty" | "refused") {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => (inbox === "empty" ? Response.json({ value: [] }) : Response.json({ error: { code: "ErrorAccessDenied" } }, { status: 403 }))),
  );
}

function run(store: { cursor: Record<string, unknown> }) {
  const sources: string[] = [];
  const mirror = {
    forSource: (source: string) => (sources.push(source), { source, has: async () => false, stalest: async () => [] }),
  };
  const ctx: SyncContext = {
    integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
    secret,
    config,
    cursor: store.cursor,
    mirror: mirror as never,
    now: NOW,
    patchSecret: async () => secret,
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

    await expect(outcome).rejects.toThrow(/403/);
    expect(store.cursor.chat).toEqual({ since: "2026-12-01T00:00:00.000Z", chats: {} });
    expect(store.cursor.mail).toEqual({});
  });

  it("reports a lost sign-in before any other failure, so the row asks the owner to sign in", async () => {
    graph("refused");
    chats.run = async () => {
      throw new SigninRequiredError();
    };
    await expect(run({ cursor: {} }).outcome).rejects.toBeInstanceOf(SigninRequiredError);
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
