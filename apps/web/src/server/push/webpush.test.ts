import { describe, expect, it } from "vitest";
import { fromBase64Url, toBase64Url } from "../lib/crypto.ts";
import { encryptPayload, loadVapidKeys, vapidAuthorization } from "./webpush.ts";

const b = fromBase64Url;

describe("aes128gcm (RFC 8291 section 5 and appendix A vector)", () => {
  it("reproduces the published request body", async () => {
    const body = await encryptPayload({
      plaintext: new TextEncoder().encode("When I grow up, I want to be a watermelon"),
      uaPublic: b("BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"),
      authSecret: b("BTBZMqHH6r4Tts7J_aSIgg"),
      salt: b("DGv6ra1nlYgDCS1FRnbzlw"),
      asKey: {
        publicRaw: b("BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"),
        privateScalar: b("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"),
      },
    });
    expect(toBase64Url(body)).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
    expect(body.length).toBe(86 + 41 + 1 + 16);
  });
});

describe("VAPID", () => {
  it("derives the public key from a PKCS#8 PEM and signs a verifiable ES256 JWT", async () => {
    const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
    const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8))}\n-----END PRIVATE KEY-----`;
    const keys = await loadVapidKeys(pem);
    const expected = toBase64Url(await crypto.subtle.exportKey("raw", pair.publicKey));
    expect(keys.publicKey).toBe(expected);

    const header = await vapidAuthorization(keys, "https://push.example", "https://brain.example", 1_000_000);
    const [, token, k] = /^vapid t=(.+), k=(.+)$/.exec(header)!;
    expect(k).toBe(expected);
    const [h, p, sig] = token!.split(".");
    expect(JSON.parse(atob(h!.replace(/-/g, "+").replace(/_/g, "/")))).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(atob(p!.replace(/-/g, "+").replace(/_/g, "/")))).toMatchObject({ aud: "https://push.example", sub: "https://brain.example" });
    const ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, pair.publicKey, b(sig!), new TextEncoder().encode(`${h}.${p}`));
    expect(ok).toBe(true);
  });
});
