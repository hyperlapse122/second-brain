import { describe, expect, it, vi } from "vitest";
import { fromBase64Url } from "../../lib/crypto.ts";
import { createMipClient, decodeCodePage, MipError, parseRpmsgFrame, RPMSG_FRAME_TYPE, type MipAuth, type Send } from "./mip.ts";

const auth: MipAuth = { identity: "ann@contoso.com", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79", tokens: { "https://aadrm.com": "rms-token" } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bytes = (text: string) => new TextEncoder().encode(text);

/** Builds an /inspect-rpmsg frame by the README's format, independently of the parser under test. */
function frame(meta: object, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const head = bytes(JSON.stringify(meta));
  const out = new Uint8Array(4 + head.length + parts.reduce((n, p) => n + p.length, 0));
  new DataView(out.buffer).setUint32(0, head.length);
  out.set(head, 4);
  let at = 4 + head.length;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const sent = (send: ReturnType<typeof vi.fn<Send>>) => {
  const [path, init] = send.mock.calls[0]!;
  return { path, headers: init.headers, body: init.body };
};

describe("MIP client", () => {
  it("sends /decrypt as raw bytes with the auth and the URI-encoded name in headers", async () => {
    const send = vi.fn<Send>(async () => new Response(bytes("plain"), { headers: { "x-mip-protected": "true", "x-mip-name": encodeURIComponent("보고서.txt"), "x-mip-label": encodeURIComponent("기밀") } }));
    const out = await createMipClient(send, auth).decrypt("보고서.txt.pfile", bytes("cipher"));
    const request = sent(send);
    expect(request.path).toBe("/decrypt");
    expect(request.body).toEqual(bytes("cipher"));
    expect(request.headers).toMatchObject({ "content-type": "application/octet-stream", "x-mip-identity": auth.identity, "x-mip-client-id": auth.clientId, "x-mip-name": encodeURIComponent("보고서.txt.pfile") });
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(request.headers["x-mip-tokens"]!)))).toEqual(auth.tokens);
    expect(out).toEqual({ protected: true, name: "보고서.txt", data: bytes("plain"), label: "기밀" });
  });

  it("hands back the caller's own bytes when the container says the file is not protected", async () => {
    const input = bytes("hello");
    const out = await createMipClient(async () => new Response(bytes("hello"), { headers: { "x-mip-protected": "false", "x-mip-name": "a.txt" } }), auth).decrypt("a.txt", input);
    expect(out).toEqual({ protected: false, name: "a.txt", data: input });
    expect(out.data).toBe(input);
  });

  it("rejects a /decrypt answer without X-Mip-Protected as unavailable", async () => {
    await expect(createMipClient(async () => new Response(bytes("x")), auth).decrypt("a", bytes("x"))).rejects.toMatchObject({ code: "unavailable" });
  });

  it("sends /inspect-rpmsg as raw bytes and reads the body, code page, and attachments from the frame", async () => {
    const reply = frame({ bodyType: "html", codePage: 949, bodyLength: 8, attachments: [{ name: "내부.txt", length: 2 }, { name: "empty", length: 0 }] }, bytes("<p>x</p>"), bytes("in"));
    const send = vi.fn<Send>(async () => new Response(reply, { headers: { "content-type": RPMSG_FRAME_TYPE } }));
    const out = await createMipClient(send, auth).inspectRpmsg(bytes("rpmsg"));
    const request = sent(send);
    expect(request.path).toBe("/inspect-rpmsg");
    expect(request.body).toEqual(bytes("rpmsg"));
    expect(request.headers["x-mip-name"]).toBeUndefined();
    expect(out).toEqual({ bodyType: "html", body: bytes("<p>x</p>"), codePage: 949, attachments: [{ name: "내부.txt", data: bytes("in") }, { name: "empty", data: new Uint8Array() }] });
  });

  it("refuses an /inspect-rpmsg answer that is not a frame", async () => {
    await expect(createMipClient(async () => json({ bodyType: "html" }), auth).inspectRpmsg(bytes("x"))).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each([
    [json({ error: "no rms token", code: "no_token", resource: "https://aadrm.com" }, 401), "no_token"],
    [json({ error: "denied", code: "access_denied" }, 403), "access_denied"],
    [json({ error: "plain", code: "not_protected" }, 422), "not_protected"],
    [json({ error: "weird" }, 403), "access_denied"],
    [json({ error: "x", code: "made_up" }, 500), "internal"],
    [new Response("Request body too large", { status: 413 }), "unsupported"],
    [new Response("<html>bad gateway</html>", { status: 502 }), "unavailable"],
  ])("maps the container's answer %#", async (response, code) => {
    await expect(createMipClient(async () => response.clone(), auth).decrypt("a", bytes("x"))).rejects.toMatchObject({ code });
  });

  it("reports an unreachable container as unavailable", async () => {
    const send = async () => {
      throw new Error("container stopped");
    };
    const error = await createMipClient(send, auth).decrypt("a", bytes("x")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(MipError);
    expect(error).toMatchObject({ code: "unavailable" });
  });

  it("keeps the resource a no_token error names", async () => {
    const error = await createMipClient(async () => json({ error: "no token", code: "no_token", resource: "https://x.aadrm.com" }, 401), auth).decrypt("a", bytes("x")).catch((e: unknown) => e);
    expect((error as MipError).resource).toBe("https://x.aadrm.com");
  });
});

describe("parseRpmsgFrame", () => {
  it("views each part inside the frame instead of copying it", () => {
    const whole = frame({ bodyType: "text", bodyLength: 2, attachments: [{ name: "a", length: 3 }] }, bytes("hi"), bytes("abc"));
    const out = parseRpmsgFrame(whole);
    expect(out.body.buffer).toBe(whole.buffer);
    expect(out.attachments[0]!.data.buffer).toBe(whole.buffer);
  });

  it.each([
    ["too short for its header", new Uint8Array(2)],
    ["shorter than its parts", frame({ bodyType: "text", bodyLength: 10, attachments: [] }, bytes("hi"))],
    ["longer than its parts", frame({ bodyType: "text", bodyLength: 1, attachments: [] }, bytes("hi"))],
    ["metadata outside the contract", frame({ bodyType: "pdf", bodyLength: 0, attachments: [] })],
  ])("rejects a frame %s", (_, bad) => {
    expect(() => parseRpmsgFrame(bad)).toThrow(MipError);
  });
});

describe("decodeCodePage", () => {
  it("decodes Korean text in code page 949 and falls back to UTF-8", () => {
    const euckr = Uint8Array.from([0xc7, 0xd1, 0xb1, 0xdb]);
    expect(decodeCodePage(euckr, 949)).toBe("한글");
    expect(decodeCodePage(bytes("héllo"))).toBe("héllo");
    expect(decodeCodePage(bytes("héllo"), 1)).toBe("héllo");
    expect(decodeCodePage(Uint8Array.from([0xe9]), 1252)).toBe("é");
  });
});
