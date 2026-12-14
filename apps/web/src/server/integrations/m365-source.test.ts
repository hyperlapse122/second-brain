import { afterEach, describe, expect, it, vi } from "vitest";
import type { M365Tokens } from "./m365-auth.ts";

vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));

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
    const seen = await new GraphMailSource(tokens).probe([
      { externalId: "<A@x>", locator: { id: "A" } },
      { externalId: "<B@x>", locator: { id: "B" } },
      { externalId: "<C@x>", locator: { id: "C" } },
    ]);
    expect(seen.get("<A@x>")).toEqual({ locator: { id: "A" }, url: "https://outlook/A" });
    expect(seen.get("<B@x>")).toBeNull();
    expect(seen.get("<C@x>")).toBeNull();
    expect(calls.every((c) => c.prefer === 'IdType="ImmutableId"')).toBe(true);
  });

  it("finds a mail mirrored before its id was kept by its Message-ID, and reads it whole", async () => {
    graph({ A: message("A", "archive") });
    const read = await new GraphMailSource(tokens).read({ externalId: "<A@x>", locator: null });
    expect(read?.at.locator).toEqual({ id: "A" });
    expect(read?.mail.text?.trim()).toBe("body of A");
  });

  it("leaves a mail unchecked when Graph fails for another reason", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({}, { status: 503 })));
    const seen = await new GraphMailSource(tokens).probe([{ externalId: "<A@x>", locator: { id: "A" } }]);
    expect(seen.size).toBe(0);
  });
});
