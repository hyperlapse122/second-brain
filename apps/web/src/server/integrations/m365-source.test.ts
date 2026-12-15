import { afterEach, describe, expect, it, vi } from "vitest";
import type { M365Tokens } from "./m365-auth.ts";

vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));
vi.mock("./outlook-ical-feed.ts", () => ({ hasOutlookIcalFeed: async () => false }));

const { GraphMailSource } = await import("./m365.ts");

const tokens = { graph: async () => "token" } as unknown as M365Tokens;
const message = (id: string, folder: string) => ({ id, internetMessageId: `<${id}@x>`, receivedDateTime: "2026-12-01T00:00:00Z", parentFolderId: folder, webLink: `https://outlook/${id}` });

/** Graph with messages by id; Deleted Items is folder `trash`. */
function graph(messages: Record<string, ReturnType<typeof message>>) {
  const calls: Array<{ url: string; prefer: string | null }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = decodeURIComponent(String(input));
      calls.push({ url, prefer: new Headers(init?.headers).get("prefer") });
      if (url.includes("/mailFolders/deleteditems")) return Response.json({ id: "trash" });
      if (url.includes("/mailFolders/junkemail")) return Response.json({ id: "junk" });
      const byFilter = /internetMessageId eq '(.+?)'/.exec(url);
      if (byFilter) return Response.json({ value: Object.values(messages).filter((m) => m.internetMessageId === byFilter[1]) });
      const id = /\/me\/messages\/([^/?]+)/.exec(url)?.[1];
      const found = id ? messages[id] : undefined;
      if (!found) return Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 });
      if (url.endsWith("/$value")) return new Response(`Message-ID: ${found.internetMessageId}\r\nSubject: s\r\n\r\nbody of ${id}`);
      return Response.json(found);
    }),
  );
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

describe("GraphMailSource", () => {
  it("counts a 404 and a message in Deleted Items as gone, and keeps the web link of one still filed", async () => {
    const calls = graph({ A: message("A", "inbox"), B: message("B", "trash") });
    const source = new GraphMailSource(tokens);
    expect(await source.locate({ externalId: "<A@x>", locator: { id: "A" } })).toEqual({ state: "present", at: { locator: { id: "A" }, url: "https://outlook/A" } });
    expect(await source.locate({ externalId: "<B@x>", locator: { id: "B" } })).toEqual({ state: "gone" });
    expect(await source.locate({ externalId: "<C@x>", locator: { id: "C" } })).toEqual({ state: "gone" });
    expect(calls.every((c) => c.prefer === 'IdType="ImmutableId"')).toBe(true);
  });

  it("counts a mail in Junk Email gone, and prefers a filed copy over one in Deleted Items", async () => {
    graph({ J: message("J", "junk"), T: { ...message("T", "trash"), internetMessageId: "<dup@x>" }, F: { ...message("F", "inbox"), internetMessageId: "<dup@x>" } });
    const source = new GraphMailSource(tokens);
    expect(await source.locate({ externalId: "<J@x>", locator: { id: "J" } })).toEqual({ state: "gone" });
    expect(await source.locate({ externalId: "<dup@x>", locator: null })).toMatchObject({ state: "present", at: { locator: { id: "F" } } });
  });

  it("finds a mail mirrored before its id was kept by its Message-ID, and reads it whole", async () => {
    graph({ A: message("A", "archive") });
    const source = new GraphMailSource(tokens);
    const presence = await source.locate({ externalId: "<A@x>", locator: null });
    if (presence.state !== "present") throw new Error("not found");
    expect(presence.at.locator).toEqual({ id: "A" });
    expect((await source.read(presence.at))?.text?.trim()).toBe("body of A");
  });

  it("cannot call a mail known only by a pre-immutable id gone, since a move changes that id", async () => {
    graph({});
    expect(await new GraphMailSource(tokens).locate({ externalId: "m365:old-regular-id", locator: null })).toEqual({ state: "unknown" });
  });

  it("throws when a search by Message-ID answers 404, so an unreachable mailbox does not make the mail gone", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { code: "ErrorItemNotFound" } }, { status: 404 })));
    await expect(new GraphMailSource(tokens).locate({ externalId: "<A@x>", locator: null })).rejects.toThrow("Microsoft Graph answered 404");
  });

  it("throws on any other Graph failure, so the check stops instead of guessing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })));
    await expect(new GraphMailSource(tokens).locate({ externalId: "<A@x>", locator: { id: "A" } })).rejects.toThrow("503");
  });
});
