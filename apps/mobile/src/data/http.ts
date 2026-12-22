import { fetch } from "expo/fetch";
import { ApiError, toApiError } from "../core/api-error";

export interface Response {
  status: number;
  /** Parsed JSON, or null when the body is not JSON. */
  body: unknown;
}

export interface Request {
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  signal?: AbortSignal | undefined;
  timeoutMs?: number;
}

/** One request with a time limit. A request that gets no answer throws an `ApiError` with a null status. */
export async function send(url: string, { method = "GET", headers, body, signal, timeoutMs = 30_000 }: Request = {}): Promise<Response> {
  const abort = new AbortController();
  const cancel = () => abort.abort();
  signal?.addEventListener("abort", cancel);
  if (signal?.aborted) cancel();
  const timer = setTimeout(cancel, timeoutMs);
  try {
    // A redirect would carry the token somewhere the owner did not type.
    const response = await fetch(url, { method, headers: headers ?? {}, ...(body === undefined ? {} : { body }), signal: abort.signal, redirect: "error" });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Not JSON: a proxy's error page, or an empty body.
    }
    return { status: response.status, body: parsed };
  } catch (error) {
    // The caller's own cancel is not a network failure.
    if (signal?.aborted) throw error;
    if (abort.signal.aborted) throw new ApiError({ status: null, code: "network", message: "Request timed out" });
    throw toApiError(error);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", cancel);
  }
}

export const formBody = (values: Record<string, string>) => ({
  method: "POST" as const,
  headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
  body: new URLSearchParams(values).toString(),
});
