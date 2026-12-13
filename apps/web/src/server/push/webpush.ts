import { fromBase64Url, toBase64Url } from "../lib/crypto.ts";

// Web Push on WebCrypto only: RFC 8291 (aes128gcm message encryption) and RFC 8292 (VAPID, ES256).

const encoder = new TextEncoder();
const RECORD_SIZE = 4096;

const concat = (...parts: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}

/** HKDF-SHA256 with a single output block, enough for every key RFC 8291 derives (at most 32 bytes). */
async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, concat(info, Uint8Array.of(1)))).slice(0, length);
}

function ecJwk(publicRaw: Uint8Array, privateScalar?: Uint8Array): JsonWebKey {
  if (publicRaw.length !== 65 || publicRaw[0] !== 4) throw new Error("Expected an uncompressed P-256 point");
  return {
    kty: "EC",
    crv: "P-256",
    x: toBase64Url(publicRaw.slice(1, 33)),
    y: toBase64Url(publicRaw.slice(33)),
    ...(privateScalar ? { d: toBase64Url(privateScalar) } : {}),
    ext: true,
  };
}

export interface EncryptOptions {
  plaintext: Uint8Array<ArrayBuffer>;
  uaPublic: Uint8Array<ArrayBuffer>;
  authSecret: Uint8Array<ArrayBuffer>;
  salt?: Uint8Array<ArrayBuffer>;
  asKey?: { publicRaw: Uint8Array<ArrayBuffer>; privateScalar: Uint8Array<ArrayBuffer> };
}

export async function encryptPayload(opts: EncryptOptions): Promise<Uint8Array<ArrayBuffer>> {
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  let asPublic: Uint8Array<ArrayBuffer>;
  let asPrivate: CryptoKey;
  if (opts.asKey) {
    asPublic = opts.asKey.publicRaw;
    asPrivate = await crypto.subtle.importKey(
      "jwk",
      ecJwk(asPublic, opts.asKey.privateScalar),
      { name: "ECDH", namedCurve: "P-256" },
      false,
      ["deriveBits"],
    );
  } else {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
    asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    asPrivate = pair.privateKey;
  }
  const uaKey = await crypto.subtle.importKey("raw", opts.uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, asPrivate, 256));

  const ikm = await hkdf(
    opts.authSecret,
    shared,
    concat(encoder.encode("WebPush: info\0"), opts.uaPublic, asPublic),
    32,
  );
  const cek = await hkdf(salt, ikm, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode("Content-Encoding: nonce\0"), 12);

  // One record: plaintext plus the 0x02 last-record delimiter.
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(opts.plaintext, Uint8Array.of(2))),
  );
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, RECORD_SIZE);
  return concat(salt, rs, Uint8Array.of(asPublic.length), asPublic, cipher);
}

export interface VapidKeys {
  /** Base64url of the raw uncompressed public point, as `applicationServerKey` expects. */
  publicKey: string;
  privateKey: CryptoKey;
}

const keyCache = new Map<string, Promise<VapidKeys>>();

export function loadVapidKeys(pem: string): Promise<VapidKeys> {
  let keys = keyCache.get(pem);
  if (!keys) {
    keys = deriveKeys(pem);
    keyCache.set(pem, keys);
  }
  return keys;
}

async function deriveKeys(pem: string): Promise<VapidKeys> {
  const der = Uint8Array.from(atob(pem.replace(/-----[A-Z ]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const params = { name: "ECDSA", namedCurve: "P-256" };
  const extractable = await crypto.subtle.importKey("pkcs8", der, params, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", extractable);
  if (!jwk.x || !jwk.y) throw new Error("VAPID_PRIVATE_KEY is not an ECDSA P-256 key");
  const publicRaw = concat(Uint8Array.of(4), fromBase64Url(jwk.x), fromBase64Url(jwk.y));
  const privateKey = await crypto.subtle.importKey("pkcs8", der, params, false, ["sign"]);
  return { publicKey: toBase64Url(publicRaw), privateKey };
}

export async function vapidAuthorization(keys: VapidKeys, audience: string, subject: string | undefined, now = Date.now()): Promise<string> {
  const header = toBase64Url(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = { aud: audience, exp: Math.floor(now / 1000) + 12 * 3600, ...(subject ? { sub: subject } : {}) };
  const input = `${header}.${toBase64Url(encoder.encode(JSON.stringify(claims)))}`;
  // WebCrypto already emits the raw r||s signature that JWS ES256 requires.
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, encoder.encode(input));
  return `vapid t=${input}.${toBase64Url(sig)}, k=${keys.publicKey}`;
}
