import { describe, expect, it, vi } from "vitest";
import { createMipClient, decodeCodePage, fromBase64, MipError, toBase64, type MipAuth } from "./mip.ts";

const auth: MipAuth = { identity: "ann@contoso.com", clientId: "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79", tokens: { "https://aadrm.com": "rms-token" } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bytes = (text: string) => new TextEncoder().encode(text);

describe("MIP client", () => {
  it("posts /decrypt with the auth, name, and base64 data, and decodes the answer", async () => {
    const send = vi.fn(async () => json({ protected: true, name: "a.txt", data: toBase64(bytes("plain")), label: "Confidential" }));
    const out = await createMipClient(send, auth).decrypt("a.pfile", bytes("cipher"));
    expect(send).toHaveBeenCalledWith("/decrypt", { auth, name: "a.pfile", data: toBase64(bytes("cipher")) });
    expect(out).toEqual({ protected: true, name: "a.txt", data: bytes("plain"), label: "Confidential" });
  });

  it("posts /inspect-rpmsg and decodes the body, code page, and attachments", async () => {
    const send = vi.fn(async () => json({ bodyType: "html", body: toBase64(bytes("<p>x</p>")), codePage: 949, attachments: [{ name: "i.txt", data: toBase64(bytes("in")) }] }));
    const out = await createMipClient(send, auth).inspectRpmsg(bytes("rpmsg"));
    expect(send).toHaveBeenCalledWith("/inspect-rpmsg", { auth, data: toBase64(bytes("rpmsg")) });
    expect(out).toEqual({ bodyType: "html", body: bytes("<p>x</p>"), codePage: 949, attachments: [{ name: "i.txt", data: bytes("in") }] });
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

describe("base64", () => {
  it("round-trips bytes larger than one chunk", () => {
    const data = Uint8Array.from({ length: 100_000 }, (_, i) => i % 256);
    expect(fromBase64(toBase64(data))).toEqual(data);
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
