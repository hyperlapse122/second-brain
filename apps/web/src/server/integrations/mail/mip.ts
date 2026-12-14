/**
 * The contract of the MIP decryption container (apps/mip). Every request is a JSON `POST`, and bytes travel as
 * base64. The container holds no secrets: each request carries short-lived access tokens, one per resource.
 */

export interface MipAuth {
  /** The signed-in user's UPN. */
  identity: string;
  /** The Entra app registration the sign-in used; MIP reports it as the application id. */
  clientId: string;
  /** Access tokens by resource URL, such as `https://aadrm.com`. */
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
  data: Uint8Array;
  label?: string;
}

export interface RpmsgContents {
  bodyType: "html" | "rtf" | "text" | "unknown";
  body: Uint8Array;
  attachments: Array<{ name: string; data: Uint8Array }>;
}

export interface MipService {
  decrypt(name: string, data: Uint8Array): Promise<MipDecrypted>;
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

export function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

type Send = (path: string, body: unknown) => Promise<Response>;

const isErrorCode = (code: unknown): code is MipErrorCode => (MIP_ERROR_CODES as readonly unknown[]).includes(code);

async function post<T>(send: Send, path: string, body: unknown): Promise<T> {
  let response: Response;
  try {
    response = await send(path, body);
  } catch (error) {
    throw new MipError("unavailable", `The MIP container did not answer: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new MipError("unavailable", `The MIP container answered ${response.status} with something that is not JSON`);
  }
  if (!response.ok) {
    const { error, code, resource } = (json ?? {}) as { error?: unknown; code?: unknown; resource?: unknown };
    throw new MipError(isErrorCode(code) ? code : "internal", typeof error === "string" ? error : `HTTP ${response.status}`, typeof resource === "string" ? resource : undefined);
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
      const r = await post<{ bodyType: RpmsgContents["bodyType"]; body: string; attachments: Array<{ name: string; data: string }> }>(send, "/inspect-rpmsg", {
        auth,
        data: toBase64(data),
      });
      return { bodyType: r.bodyType, body: fromBase64(r.body), attachments: r.attachments.map((a) => ({ name: a.name, data: fromBase64(a.data) })) };
    },
  };
}
