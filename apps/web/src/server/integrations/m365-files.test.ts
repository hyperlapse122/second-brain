import { afterEach, describe, expect, it, vi } from "vitest";
import { GraphClient } from "./graph-client.ts";
import { MAX_ATTACHMENT_BYTES, TOO_LARGE } from "./mail/attachments.ts";
import { noMip } from "./mail/mip.ts";
import { openM365Session } from "./m365-session.ts";

vi.mock("cloudflare:workers", () => ({ env: {}, exports: {} }));
vi.mock("./m365-session.ts", () => ({ openM365Session: vi.fn() }));
vi.mock("./mail/mip-binding.ts", () => ({ openMip: vi.fn() }));

const { isDriveUrl, readDriveFile, readLinkedDriveFile, shareToken } = await import("./m365-files.ts");

const URL_IN_NOTE = "https://contoso.sharepoint.com/:t:/s/team/EabC123?e=xyz";

const graph = new GraphClient({ graph: async () => "token" });
const reader = { graph, mip: noMip, grantsFiles: () => false };

function stubGraph(handler: (url: string) => Response) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    return handler(url);
  });
  return calls;
}

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

afterEach(() => vi.unstubAllGlobals());

describe("shareToken", () => {
  it("matches the documented example: unpadded base64url behind u!", () => {
    expect(shareToken("https://onedrive.live.com/redir?resid=1231244193912!12&authKey=1201919!12921!1")).toBe(
      "u!aHR0cHM6Ly9vbmVkcml2ZS5saXZlLmNvbS9yZWRpcj9yZXNpZD0xMjMxMjQ0MTkzOTEyITEyJmF1dGhLZXk9MTIwMTkxOSExMjkyMSEx",
    );
  });

  it("uses the URL-safe alphabet and encodes non-ASCII as UTF-8", () => {
    const token = shareToken("https://contoso.sharepoint.com/문서?a=>>>???");
    expect(token).toMatch(/^u![A-Za-z0-9_-]+$/);
    const body = token.slice(2).replace(/-/g, "+").replace(/_/g, "/");
    expect(new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0)))).toBe("https://contoso.sharepoint.com/문서?a=>>>???");
  });
});

describe("isDriveUrl", () => {
  it.each([
    "https://contoso.sharepoint.com/sites/team/Shared%20Documents/a.docx",
    "https://contoso-my.sharepoint.com/:w:/g/personal/me_contoso_com/Eabc",
    "https://onedrive.live.com/redir?resid=1",
    "https://1drv.ms/w/s!Abc",
  ])("accepts %s", (url) => expect(isDriveUrl(url)).toBe(true));

  it.each([
    "http://contoso.sharepoint.com/a.docx",
    "https://sharepoint.com.evil.example/a.docx",
    "https://evil.example/contoso.sharepoint.com",
    "https://notonedrive.live.com.example/x",
    "https://169.254.169.254/latest/meta-data",
    "not a url",
  ])("refuses %s", (url) => expect(isDriveUrl(url)).toBe(false));
});

describe("readDriveFile", () => {
  it("reads a small text file through the share, after checking what it is", async () => {
    const calls = stubGraph((url) => (url.includes("/content") ? new Response("# 회의록\n결정: 예산 승인") : json({ name: "notes.md", size: 20, file: { mimeType: "text/markdown" } })));
    const read = await readDriveFile(URL_IN_NOTE, reader);
    expect(read).toEqual({ state: "found", name: "notes.md", text: "# 회의록\n결정: 예산 승인" });
    expect(calls[0]).toBe(`https://graph.microsoft.com/v1.0/shares/${shareToken(URL_IN_NOTE)}/driveItem?$select=name,size,file`);
    expect(calls[1]).toBe(`https://graph.microsoft.com/v1.0/shares/${shareToken(URL_IN_NOTE)}/driveItem/content`);
  });

  it("refuses a folder without downloading", async () => {
    const calls = stubGraph(() => json({ name: "Project", size: 100, folder: {} }));
    const read = await readDriveFile(URL_IN_NOTE, reader);
    expect(read.state).toBe("unavailable");
    expect(calls).toHaveLength(1);
  });

  it("refuses an oversize file without downloading", async () => {
    const calls = stubGraph(() => json({ name: "big.pdf", size: MAX_ATTACHMENT_BYTES + 1, file: { mimeType: "application/pdf" } }));
    const read = await readDriveFile(URL_IN_NOTE, reader);
    expect(read).toEqual({ state: "unavailable", reason: `big.pdf: ${TOO_LARGE}` });
    expect(calls).toHaveLength(1);
  });

  it("refuses a file whose body outgrows the cap despite a small declared size", async () => {
    stubGraph((url) => (url.includes("/content") ? new Response(new Uint8Array(MAX_ATTACHMENT_BYTES + 1)) : json({ name: "lie.txt", size: 10, file: { mimeType: "text/plain" } })));
    expect(await readDriveFile(URL_IN_NOTE, reader)).toEqual({ state: "unavailable", reason: `lie.txt: ${TOO_LARGE}` });
  });

  it("says so when the link cannot be opened", async () => {
    stubGraph(() => new Response("{}", { status: 404 }));
    expect((await readDriveFile(URL_IN_NOTE, reader)).state).toBe("unavailable");
  });

  it("turns a file that cannot be read as text into an unavailable result, named and separated from the skip note", async () => {
    stubGraph((url) => (url.includes("/content") ? new Response(new Uint8Array([1, 2, 3])) : json({ name: "app.exe", size: 3, file: { mimeType: "application/octet-stream" } })));
    const read = await readDriveFile(URL_IN_NOTE, reader);
    expect(read.state === "unavailable" && read.reason).toMatch(/^app\.exe: \S/);
  });

  it("tells the owner to sign in again when Graph refuses with 403 and the login lacks file access", async () => {
    stubGraph(() => new Response(JSON.stringify({ error: { code: "accessDenied" } }), { status: 403 }));
    const read = await readDriveFile(URL_IN_NOTE, { ...reader, grantsFiles: () => false });
    expect(read.state === "unavailable" && read.reason).toMatch(/sign in again/);
  });

  it("blames the file, not the login, when Graph refuses with 403 and the login has file access", async () => {
    stubGraph(() => new Response(JSON.stringify({ error: { code: "accessDenied" } }), { status: 403 }));
    const read = await readDriveFile(URL_IN_NOTE, { ...reader, grantsFiles: () => true });
    expect(read.state === "unavailable" && read.reason).toMatch(/another organization or was not shared/);
    expect(read.state === "unavailable" && read.reason).not.toMatch(/sign in again/);
  });
});

describe("readLinkedDriveFile", () => {
  const signedIn = (grantedScope: string) => vi.mocked(openM365Session).mockResolvedValue({ tokens: { graph: async () => "token", grantedScope }, upn: "me@contoso.com", clientId: "c" } as never);
  const denied = () => stubGraph(() => new Response("{}", { status: 403 }));

  it("asks for a new sign-in when the stored token's scope lacks Files.Read.All", async () => {
    signedIn("User.Read Mail.Read");
    denied();
    const read = await readLinkedDriveFile("ws_1", URL_IN_NOTE);
    expect(read.state === "unavailable" && read.reason).toMatch(/sign in again/);
  });

  it("blames the file when the stored token's scope covers Files.Read.All", async () => {
    signedIn("https://graph.microsoft.com/Files.Read.All https://graph.microsoft.com/Mail.Read");
    denied();
    const read = await readLinkedDriveFile("ws_1", URL_IN_NOTE);
    expect(read.state === "unavailable" && read.reason).toMatch(/another organization or was not shared/);
  });
});
