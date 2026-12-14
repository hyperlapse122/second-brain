import { z } from "zod";
import { toBase64Url } from "../../lib/crypto.ts";
import { readCapped } from "../../lib/read-capped.ts";

/**
 * The contract of the MIP decryption container (apps/mip; its README has the full wire format). A request body is
 * the file's raw bytes, and the auth travels in `X-Mip-*` headers. `/decrypt` answers raw bytes with headers;
 * `/inspect-rpmsg` answers one length-prefixed frame. The container holds no secrets: each request carries
 * short-lived access tokens, one per resource.
 */

export interface MipAuth {
  /** The signed-in user's UPN. */
  identity: string;
  /** The Entra app registration the sign-in used; MIP reports it as the application id. */
  clientId: string;
  /** Access tokens by resource URL. The ProtectionOnly engine needs only `https://aadrm.com`. */
  tokens: Record<string, string>;
}

export const MIP_ERROR_CODES = ["no_token", "access_denied", "not_protected", "unsupported", "internal", "unavailable"] as const;
export type MipErrorCode = (typeof MIP_ERROR_CODES)[number];

/** `unavailable` is this side's own: the container could not be reached, or answered something that is not the contract. */
export class MipError extends Error {
  constructor(
    readonly code: MipErrorCode,
    message: string,
    readonly resource?: string,
  ) {
    super(message);
  }
}

export interface MipDecrypted {
  protected: boolean;
  /** The output name; a `.pfile` wrapper comes back with its original extension. */
  name: string;
  data: Uint8Array<ArrayBuffer>;
  label?: string;
}

export interface RpmsgContents {
  bodyType: "html" | "rtf" | "text" | "unknown";
  body: Uint8Array<ArrayBuffer>;
  /** Windows code page of `body` when it is text or HTML; UTF-8 when absent. */
  codePage?: number;
  attachments: Array<{ name: string; data: Uint8Array<ArrayBuffer> }>;
}

export interface MipService {
  decrypt(name: string, data: Uint8Array<ArrayBuffer>): Promise<MipDecrypted>;
  inspectRpmsg(data: Uint8Array<ArrayBuffer>): Promise<RpmsgContents>;
}

/** Opens the decryptor for one workspace, or null when it has no live Microsoft 365 sign-in or the container is not deployed. */
export type MipResolver = () => Promise<MipService | null>;

export const noMip: MipResolver = async () => null;

/** What one reply may hold. A 10 MB file decrypts to about as much; this leaves room and still fits the isolate. */
export const MAX_REPLY_BYTES = 25_000_000;
export const RPMSG_FRAME_TYPE = "application/x-mip-rpmsg-frame";

export type Send = (path: string, init: { headers: Record<string, string>; body: Uint8Array<ArrayBuffer> }) => Promise<Response>;

/** What a status means when the body names no code. */
const STATUS_CODES: Record<number, MipErrorCode> = { 401: "no_token", 403: "access_denied", 422: "unsupported" };

const isErrorCode = (code: unknown): code is MipErrorCode => (MIP_ERROR_CODES as readonly unknown[]).includes(code);

const garbled = (what: string) => new MipError("unavailable", `The MIP container answered ${what}`);

export const authHeaders = (auth: MipAuth): Record<string, string> => ({
  "content-type": "application/octet-stream",
  "x-mip-identity": auth.identity,
  "x-mip-client-id": auth.clientId,
  "x-mip-tokens": toBase64Url(new TextEncoder().encode(JSON.stringify(auth.tokens))),
});

/** Sends one request and returns a 2xx response; anything else becomes a MipError. */
async function call(send: Send, path: string, headers: Record<string, string>, body: Uint8Array<ArrayBuffer>): Promise<Response> {
  let response: Response;
  try {
    response = await send(path, { headers, body });
  } catch (error) {
    throw new MipError("unavailable", `The MIP container did not answer: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.ok) return response;
  if (response.status === 413) throw new MipError("unsupported", "The file is too large for the MIP container");
  let json: unknown;
  try {
    json = JSON.parse(await response.text());
  } catch {
    throw garbled(`${response.status} with something that is not JSON`);
  }
  const { error, code, resource } = (json ?? {}) as { error?: unknown; code?: unknown; resource?: unknown };
  throw new MipError(isErrorCode(code) ? code : (STATUS_CODES[response.status] ?? "internal"), typeof error === "string" ? error : `HTTP ${response.status}`, typeof resource === "string" ? resource : undefined);
}

async function readReply(response: Response): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = await readCapped(response, MAX_REPLY_BYTES);
  if (!bytes) throw new MipError("unsupported", "The decrypted content is too large to read");
  return bytes;
}

/** A URI-encoded header, or undefined when absent. */
function encodedHeader(response: Response, name: string): string | undefined {
  const raw = response.headers.get(name);
  if (raw === null) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    throw garbled(`a malformed ${name} header`);
  }
}

const frameMetaSchema = z.object({
  bodyType: z.enum(["html", "rtf", "text", "unknown"]),
  codePage: z.number().int().optional(),
  bodyLength: z.number().int().nonnegative(),
  attachments: z.array(z.object({ name: z.string(), length: z.number().int().nonnegative() })),
});

/**
 * Reads the `/inspect-rpmsg` frame: a big-endian uint32 N, N bytes of JSON metadata, then the body and each attachment
 * back to back with the lengths the metadata names. Every part is a view into `frame`, so nothing is copied.
 */
export function parseRpmsgFrame(frame: Uint8Array<ArrayBuffer>): RpmsgContents {
  if (frame.length < 4) throw garbled("a frame shorter than its header");
  const metaLength = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(0);
  let at = 4;
  const take = (length: number) => {
    if (at + length > frame.length) throw garbled("a frame shorter than its parts");
    const part = frame.subarray(at, at + length);
    at += length;
    return part;
  };
  let meta: z.infer<typeof frameMetaSchema>;
  try {
    meta = frameMetaSchema.parse(JSON.parse(new TextDecoder().decode(take(metaLength))));
  } catch (error) {
    if (error instanceof MipError) throw error;
    throw garbled("frame metadata that is not the contract");
  }
  const body = take(meta.bodyLength);
  const attachments = meta.attachments.map((a) => ({ name: a.name, data: take(a.length) }));
  if (at !== frame.length) throw garbled("a frame longer than its parts");
  return { bodyType: meta.bodyType, body, ...(meta.codePage ? { codePage: meta.codePage } : {}), attachments };
}

/** Speaks the container's HTTP contract through `send`, which carries one request to it (the Durable Object's `fetch`). */
export function createMipClient(send: Send, auth: MipAuth): MipService {
  const headers = authHeaders(auth);
  return {
    async decrypt(name, data) {
      const response = await call(send, "/decrypt", { ...headers, "x-mip-name": encodeURIComponent(name) }, data);
      const flag = response.headers.get("x-mip-protected");
      if (flag !== "true" && flag !== "false") throw garbled("without X-Mip-Protected");
      if (flag === "false") {
        // The body echoes the input; the caller already holds it.
        await response.body?.cancel();
        return { protected: false, name, data };
      }
      const label = encodedHeader(response, "x-mip-label");
      return { protected: true, name: encodedHeader(response, "x-mip-name") || name, data: await readReply(response), ...(label ? { label } : {}) };
    },
    async inspectRpmsg(data) {
      const response = await call(send, "/inspect-rpmsg", headers, data);
      if (!response.headers.get("content-type")?.startsWith(RPMSG_FRAME_TYPE)) {
        await response.body?.cancel();
        throw garbled(`${response.headers.get("content-type") ?? "no content type"} instead of a frame`);
      }
      return parseRpmsgFrame(await readReply(response));
    },
  };
}

const CODE_PAGE_LABELS: Record<number, string> = { 949: "euc-kr", 932: "shift_jis", 936: "gbk", 950: "big5", 20127: "us-ascii", 65001: "utf-8" };

/** Decodes message text in its Windows code page; a page this runtime has no decoder for reads as UTF-8. */
export function decodeCodePage(bytes: Uint8Array, codePage?: number): string {
  const labels = codePage ? [CODE_PAGE_LABELS[codePage], `windows-${codePage}`, codePage >= 28591 && codePage <= 28599 ? `iso-8859-${codePage - 28590}` : undefined] : [];
  for (const label of labels) {
    if (!label) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch {
      // An unknown label throws; try the next one.
    }
  }
  return new TextDecoder().decode(bytes);
}
