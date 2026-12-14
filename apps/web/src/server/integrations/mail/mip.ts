/**
 * The contract of the MIP decryption container (apps/mip). Every request is a JSON `POST`, and bytes travel as
 * base64. The container holds no secrets: each request carries short-lived access tokens, one per resource.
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
  inspectRpmsg(data: Uint8Array): Promise<RpmsgContents>;
}

/** Opens the decryptor for one workspace, or null when it has no live Microsoft 365 sign-in or the container is not deployed. */
export type MipResolver = () => Promise<MipService | null>;

export const noMip: MipResolver = async () => null;

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

type Send = (path: string, body: unknown) => Promise<Response>;

/** What a status means when the body names no code. */
const STATUS_CODES: Record<number, MipErrorCode> = { 401: "no_token", 403: "access_denied", 422: "unsupported" };

const isErrorCode = (code: unknown): code is MipErrorCode => (MIP_ERROR_CODES as readonly unknown[]).includes(code);

async function post<T>(send: Send, path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await send(path, body);
  } catch (error) {
    throw new MipError("unavailable", `The MIP container did not answer: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status === 413) throw new MipError("unsupported", "The file is too large for the MIP container");
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new MipError("unavailable", `The MIP container answered ${response.status} with something that is not JSON`);
  }
  if (!response.ok) {
    const { error, code, resource } = (json ?? {}) as { error?: unknown; code?: unknown; resource?: unknown };
    throw new MipError(isErrorCode(code) ? code : (STATUS_CODES[response.status] ?? "internal"), typeof error === "string" ? error : `HTTP ${response.status}`, typeof resource === "string" ? resource : undefined);
  }
  return json as T;
}

/** Speaks the container's HTTP contract through `send`, which carries one request to it (the Durable Object's `fetch`). */
export function createMipClient(send: Send, auth: MipAuth): MipService {
  return {
    async decrypt(name, data) {
      const r = await post<{ protected: boolean; name: string; data: string; label?: string }>(send, "/decrypt", { auth, name, data: toBase64(data) });
      return { protected: r.protected, name: r.name, data: fromBase64(r.data), ...(r.label ? { label: r.label } : {}) };
    },
    async inspectRpmsg(data) {
      const r = await post<{ bodyType: RpmsgContents["bodyType"]; body: string; codePage?: number; attachments: Array<{ name: string; data: string }> }>(send, "/inspect-rpmsg", {
        auth,
        data: toBase64(data),
      });
      return { bodyType: r.bodyType, body: fromBase64(r.body), ...(r.codePage ? { codePage: r.codePage } : {}), attachments: r.attachments.map((a) => ({ name: a.name, data: fromBase64(a.data) })) };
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
