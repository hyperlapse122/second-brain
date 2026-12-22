import { apiError, briefResult, captureResult, containerList, notePage, noteDetail, noteRow, recallResult, workspaceList, type CaptureOnce } from "@h82/brain-api";
import { z } from "zod";
import { ApiError, failureFromResponse, isRetryable, isSignedOut, SIGNED_OUT, toApiError } from "../core/api-error";
import { send, type Request } from "./http";
import { sessions } from "./session";

/**
 * A session that cannot be had now, on a locked device or while the token endpoint answers something odd, counts as no
 * answer: the request itself was never refused, so what waits to be sent is tried again.
 */
const freshSession = (rejected?: string) =>
  sessions.fresh(rejected === undefined ? {} : { rejected }).catch((error: unknown) => {
    const failure = toApiError(error);
    throw isSignedOut(failure) || isRetryable(failure) ? failure : new ApiError({ status: null, code: "network", message: failure.message });
  });

/**
 * A request as the owner. A 401 renews the token once: the server may have revoked it before it expired. With `origin`
 * it goes to that server or, when the session is for another one by now, nowhere.
 */
async function request<S extends z.ZodType>(schema: S, path: string, { origin, ...init }: Request & { origin?: string } = {}): Promise<z.output<S>> {
  let session = await freshSession();
  if (origin !== undefined && session.origin !== origin) throw new ApiError({ status: 401, code: SIGNED_OUT, message: "Signed in to another server" });
  const run = () => send(`${session.origin}/api/v1${path}`, { ...init, headers: { ...init.headers, Accept: "application/json", Authorization: `Bearer ${session.tokens.accessToken}` } });
  let response = await run();
  if (response.status === 401) {
    session = await freshSession(session.tokens.accessToken);
    response = await run();
  }
  if (response.status < 200 || response.status >= 300 || apiError.safeParse(response.body).success) {
    throw failureFromResponse(response.status, response.body);
  }
  const parsed = schema.safeParse(response.body);
  if (!parsed.success) throw new ApiError({ status: response.status, code: "invalid_response", message: "서버의 응답을 읽지 못했어요." });
  return parsed.data;
}

const query = (values: Record<string, string | null | undefined>) => {
  const entries = Object.entries(values).filter((entry): entry is [string, string] => !!entry[1]);
  return entries.length ? `?${new URLSearchParams(entries).toString()}` : "";
};

const post = (body?: unknown): Request =>
  body === undefined ? { method: "POST" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };

const changed = z.object({ note: noteRow });
const notePath = (id: string) => `/notes/${encodeURIComponent(id)}`;
const change = (id: string, action: string, body?: unknown) => request(changed, `${notePath(id)}/${action}`, post(body)).then((result) => result.note);

export const api = {
  workspaces: (signal?: AbortSignal) => request(workspaceList, "/workspaces", { signal }),
  containers: (workspace: string | null, signal?: AbortSignal) => request(containerList, `/containers${query({ workspace })}`, { signal }),
  brief: (workspace: string | null, signal?: AbortSignal) => request(briefResult, `/brief${query({ workspace })}`, { signal }),
  notes: (p: { workspace: string | null; container: string | null; cursor: string | null }, signal?: AbortSignal) =>
    request(notePage, `/notes${query({ workspace: p.workspace, container: p.container, cursor: p.cursor })}`, { signal }),
  note: (id: string, signal?: AbortSignal) => request(noteDetail, notePath(id), { signal }),
  recall: (q: string, workspace: string | null, signal?: AbortSignal) => request(recallResult, `/recall${query({ q, workspace, limit: "20" })}`, { signal }),

  resolve: (id: string, action: "done" | "reopen") => change(id, "resolve", { action }),
  acceptSuggestion: (id: string) => change(id, "accept-suggestion"),
  move: (id: string, to: { workspace?: string; container: string | null }) => change(id, "move", to),
  trash: (id: string) => change(id, "trash"),
  restore: (id: string) => change(id, "restore"),

  capture: (origin: string, body: { content: string; title?: string | undefined; url?: string | undefined; workspace?: string | undefined; source: string; once: CaptureOnce }) =>
    request(captureResult, "/capture", { ...post(body), origin }),

  captureFile: (origin: string, upload: { body: Uint8Array<ArrayBuffer>; contentType: string }) =>
    request(captureResult, "/capture/file", { method: "POST", headers: { "Content-Type": upload.contentType }, body: upload.body, timeoutMs: 180_000, origin }),
};
