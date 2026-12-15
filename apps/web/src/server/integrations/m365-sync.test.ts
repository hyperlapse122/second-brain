import { afterEach, describe, expect, it, vi } from "vitest";
import type { Integration } from "../db/schema.ts";
import type { Mirror } from "./mirror.ts";
import type { SyncContext } from "./types.ts";

vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));
vi.mock("./outlook-ical-feed.ts", () => ({ hasOutlookIcalFeed: async () => false }));
vi.mock("./mail/pipeline.ts", () => ({
  parseMail: vi.fn(async () => ({})),
  captureMail: vi.fn(async () => ({ title: "t", content: "c", original: "o", tags: ["email"], sentAt: null })),
}));

const { syncMail } = await import("./m365.ts");

const STAMP = "2026-12-01T00:00:00Z";
const messages = [
  { id: "A", internetMessageId: "<a@x>", receivedDateTime: STAMP },
  { id: "B", internetMessageId: "<b@x>", receivedDateTime: "2026-12-01T00:00:01Z" },
];
const secret = JSON.stringify({ tokens: { refreshToken: "r", accessToken: "a", expiresAt: Date.now() + 3_600_000, scope: "User.Read Mail.Read Chat.Read Calendars.Read" } });
const config = { tenantId: "7b5f3fb3-fa67-4870-aa34-d9dfa4e18bad", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79" };

/** Graph, where reading message A's MIME never returns: the isolate dies there (out of memory) and the run is lost. */
function graph(onPoisonRead: () => void) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/mailFolders/inbox/messages")) return Response.json({ value: messages });
    if (url.includes("/messages/A/")) {
      onPoisonRead();
      return new Promise<Response>(() => undefined);
    }
    return new Response("MIME");
  });
}

/** One sync run against the stored cursor; resolves with the outcome, or with "died" when the isolate died. */
async function runOnce(store: { cursor: Record<string, unknown> }, upserted: string[]) {
  let died!: () => void;
  const death = new Promise<"died">((resolve) => (died = () => resolve("died")));
  vi.stubGlobal("fetch", graph(() => setTimeout(died, 0)));
  const ctx: SyncContext = {
    integration: { id: "int_1", workspaceId: "ws_1" } as Integration,
    secret,
    config,
    cursor: store.cursor,
    mirror: { has: async () => false, upsert: async (item: { externalId: string }) => void upserted.push(item.externalId), stalest: async () => [] } as unknown as Mirror,
    now: Date.parse("2026-12-02T00:00:00Z"),
    patchSecret: async () => secret,
    saveCursor: async (cursor) => void (store.cursor = cursor),
  };
  const outcome = await Promise.race([syncMail(ctx), death]);
  if (outcome !== "died") store.cursor = outcome.cursor;
  return outcome;
}

afterEach(() => vi.unstubAllGlobals());

describe("m365 sync with a message that kills the isolate", () => {
  it("retries it once more, then skips it so the rest of the inbox still syncs", async () => {
    const store = { cursor: { since: "2026-11-30T00:00:00Z", atSince: [] } as Record<string, unknown> };
    const upserted: string[] = [];

    expect(await runOnce(store, upserted)).toBe("died");
    expect(store.cursor.inflight).toEqual({ id: "A", attempts: 1 });
    expect(await runOnce(store, upserted)).toBe("died");
    expect(store.cursor.inflight).toEqual({ id: "A", attempts: 2 });

    const third = await runOnce(store, upserted);
    expect(third).toMatchObject({ created: 1 });
    expect(upserted).toEqual(["<b@x>"]);
    expect(store.cursor).toEqual({ since: "2026-12-01T00:00:01Z", atSince: ["B"], ids: "immutable" });
  });
});
