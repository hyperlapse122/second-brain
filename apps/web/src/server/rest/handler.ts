import { captureOnce, fileCaptureMeta, MAX_CAPTURE_FILE_BYTES, moveRequest, resolveRequest, type CaptureOnce, type FileCaptureMeta } from "@h82/brain-api";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { INTEGRATION_NOTE_SOURCES } from "../../shared/enums.ts";
import { NOTE_KINDS, NOTE_STATUSES, type Note } from "../db/schema.ts";
import { listAccessibleWorkspaces, type Access } from "../domain/access.ts";
import { brief } from "../domain/brief.ts";
import { requireIsoDate } from "../domain/dates.ts";
import { DomainError, httpStatus, invalid, tooLarge } from "../domain/errors.ts";
import { captureFile } from "../domain/file-capture.ts";
import { acceptSuggestion, captureNoteOnce, getNoteDetail, moveNote, pageNotes, restoreNote, transitionNote, trashNote } from "../domain/notes.ts";
import { listContainers } from "../domain/organize.ts";
import { recall } from "../domain/recall.ts";
import { resolveToken, TOKEN_PREFIX } from "../domain/tokens.ts";
import { briefView, iso, noteDetailView, noteRowViews, recallHitViews } from "../views.ts";

const MAX_BODY_BYTES = 512 * 1024;
/** The file and, beside it, as much text as a JSON capture may hold. */
const MAX_UPLOAD_BYTES = MAX_CAPTURE_FILE_BYTES + MAX_BODY_BYTES;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...CORS, "Cache-Control": "no-store", ...headers } });
}

const fail = (status: number, code: string, message: string, headers?: Record<string, string>) =>
  json({ ok: false, error: { code, message } }, status, headers);

const captureBody = z.object({
  content: z.string().min(1),
  title: z.string().optional(),
  workspace: z.string().optional(),
  container: z.string().optional(),
  kind: z.enum(NOTE_KINDS).optional(),
  tags: z.array(z.string()).optional(),
  due: z.string().optional(),
  url: z.string().max(2000).optional(),
  source: z.string().max(40).optional(),
  once: captureOnce.optional(),
});

const recallQuery = z.object({
  workspace: z.string().optional(),
  container: z.string().optional(),
  kind: z.enum(NOTE_KINDS).optional(),
  status: z.enum(NOTE_STATUSES).optional(),
  tag: z.string().optional(),
  trashed: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
});

const noteListQuery = z.object({
  workspace: z.string().optional(),
  container: z.string().optional(),
  kind: z.enum(NOTE_KINDS).optional(),
  cursor: z.string().optional(),
});

const intParam = (value: string | null, fallback: number, max: number) => {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), max) : fallback;
};

const unauthorized = () =>
  fail(401, "unauthorized", "Send an OAuth access token or a personal access token (sb_…) as 'Authorization: Bearer …'", {
    "WWW-Authenticate": 'Bearer realm="second-brain", error="invalid_token"',
  });

async function authenticate(request: Request): Promise<Access | Response> {
  const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!bearer) return unauthorized();
  if (bearer.startsWith(TOKEN_PREFIX)) return (await resolveToken(bearer, "api")) ?? unauthorized();
  const { checkOAuthToken } = await import("../auth/oauth-caller.ts");
  const check = await checkOAuthToken(request, env.APP_ORIGIN, "api");
  if ("caller" in check) return check.caller?.access ?? unauthorized();
  if (check.challenge.status !== 403) return unauthorized();
  return fail(403, "forbidden", "This access token lacks the memory:read scope", {
    "WWW-Authenticate": check.challenge.headers.get("www-authenticate") ?? "Bearer",
  });
}

export async function handleRest(request: Request): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const response = await answer(request);
  await discardBody(request);
  return response;
}

async function answer(request: Request): Promise<Response> {
  try {
    const access = await authenticate(request);
    return access instanceof Response ? access : await route(request, access);
  } catch (error) {
    if (error instanceof DomainError) return fail(httpStatus(error), error.code, error.message);
    if (error instanceof z.ZodError) return fail(400, "invalid", error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    console.error("rest failed", error);
    return fail(500, "internal", "Internal error");
  }
}

interface Call {
  request: Request;
  access: Access;
  query: URLSearchParams;
  /** The path's captured segments, decoded. */
  args: string[];
}

type Route = [method: "GET" | "POST", path: RegExp, handle: (call: Call) => Promise<Response>];

function parseJson(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw invalid(`${what} must be JSON`);
  }
}

async function readJson(request: Request): Promise<unknown> {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw tooLarge("Body is too large");
  return parseJson(text, "Body");
}

/** The body, or null when it is over `max`. An oversized one is still read to its end, for the reason `discardBody` gives. */
async function readUpTo(request: Request, max: number): Promise<ArrayBuffer | null> {
  const declaredOver = Number(request.headers.get("content-length")) > max;
  let size = 0;
  const kept = request.body?.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (!declaredOver && size <= max) controller.enqueue(chunk);
      },
    }),
  );
  const bytes = await new Response(kept).arrayBuffer();
  return declaredOver || size > max ? null : bytes;
}

/** A client still sending when the answer arrives can see a broken connection in place of the status, a 401 included. */
async function discardBody(request: Request): Promise<void> {
  if (request.body && !request.bodyUsed) await request.body.pipeTo(new WritableStream()).catch(() => {});
}

async function readUpload(request: Request): Promise<{ file: File; meta: FileCaptureMeta }> {
  const bytes = await readUpTo(request, MAX_UPLOAD_BYTES);
  if (!bytes) throw tooLarge("Body is too large");
  let form: FormData;
  try {
    form = await new Response(bytes, { headers: { "Content-Type": request.headers.get("content-type") ?? "" } }).formData();
  } catch {
    throw invalid("Body must be multipart/form-data");
  }
  const files = form.getAll("file") as Array<File | string>;
  const [file] = files;
  if (files.length !== 1 || !(file instanceof File)) throw invalid("Send one file as the 'file' part");
  if (file.size > MAX_CAPTURE_FILE_BYTES) throw tooLarge(`The file is larger than ${MAX_CAPTURE_FILE_BYTES} bytes`);
  const meta = form.get("meta") ?? "{}";
  if (typeof meta !== "string") throw invalid("Send 'meta' as a text part");
  return { file, meta: fileCaptureMeta.parse(parseJson(meta, "meta")) };
}

// "web" marks a dashboard capture, which ingest trusts with the owner's MCP servers, and an integration's name lets
// `read_linked_file` open the note's links with the owner's sign-in. A token can claim neither.
const RESERVED_SOURCES: readonly string[] = ["web", ...INTEGRATION_NOTE_SOURCES];
const clientSource = (source: string | undefined) => (source && !RESERVED_SOURCES.includes(source) ? source : "api");

const captureKey = (once: CaptureOnce | undefined) => once && { key: once.key, at: Date.parse(once.at) };

const captured = ({ id, created }: { id: string; created: boolean }) => json({ ok: true, id }, created ? 201 : 200);

async function captureText({ request, access }: Call): Promise<Response> {
  const body = captureBody.parse(await readJson(request));
  const input = {
    content: body.content,
    title: body.title,
    workspace: body.workspace,
    container: body.container,
    kind: body.kind,
    tags: body.tags,
    dueAt: body.due ? requireIsoDate(body.due) : undefined,
    source: clientSource(body.source),
    externalUrl: body.url ?? null,
  };
  return captured(await captureNoteOnce(access, input, captureKey(body.once)));
}

async function captureUpload({ request, access }: Call): Promise<Response> {
  const { file, meta } = await readUpload(request);
  const upload = { name: meta.name ?? file.name, mimeType: file.type, bytes: new Uint8Array(await file.arrayBuffer()) };
  const input = { content: meta.content, title: meta.title, workspace: meta.workspace, source: clientSource(meta.source) };
  return captured(await captureFile(access, upload, input, captureKey(meta.once), env.AI));
}

async function listWorkspaces({ access }: Call): Promise<Response> {
  const rows = await listAccessibleWorkspaces(access);
  return json({
    ok: true,
    default: access.defaultWorkspaceId,
    canWrite: access.canWrite,
    workspaces: rows.map((w) => ({ id: w.id, slug: w.slug, name: w.name, kind: w.kind, color: w.color, status: w.status })),
  });
}

async function listActiveContainers({ access, query }: Call): Promise<Response> {
  const [rows, spaces] = await Promise.all([
    listContainers(access, { workspace: query.get("workspace") ?? undefined, status: "active" }),
    listAccessibleWorkspaces(access),
  ]);
  const slug = new Map(spaces.map((w) => [w.id, w.slug]));
  return json({
    ok: true,
    containers: rows.map((c) => ({
      id: c.id,
      workspace: slug.get(c.workspaceId) ?? c.workspaceId,
      kind: c.kind,
      name: c.name,
      description: c.description,
      status: c.status,
      deadline: iso(c.deadlineAt),
      noteCount: c.noteCount,
    })),
  });
}

async function listNotePage({ access, query }: Call): Promise<Response> {
  const filter = noteListQuery.parse(Object.fromEntries(query));
  const page = await pageNotes(access, { ...filter, limit: intParam(query.get("limit"), 30, 100) });
  return json({ ok: true, notes: await noteRowViews(page.notes), next: page.next });
}

async function showNote({ access, args }: Call): Promise<Response> {
  const detail = await getNoteDetail(access, args[0]!);
  const view = await noteDetailView(detail);
  return json({ ok: true, ...view, note: { ...view.note, url: detail.note.externalUrl } });
}

async function searchNotes({ access, query }: Call): Promise<Response> {
  const text = query.get("q")?.trim();
  if (!text) throw invalid("Query parameter q is required");
  const filter = recallQuery.parse(Object.fromEntries(query));
  const result = await recall(access, { ...filter, query: text, limit: intParam(query.get("limit"), 8, 30) });
  return json({ ok: true, semantic: result.semantic, hits: await recallHitViews(result) });
}

async function showBrief({ access, query }: Call): Promise<Response> {
  return json({ ok: true, ...(await briefView(await brief(access, query.get("workspace") ?? undefined))) });
}

type NoteAction = (access: Access, id: string, request: Request) => Promise<Note>;

const NOTE_ACTIONS: Record<string, NoteAction> = {
  resolve: async (access, id, request) => transitionNote(access, id, resolveRequest.parse(await readJson(request)).action),
  "accept-suggestion": (access, id) => acceptSuggestion(access, id),
  move: async (access, id, request) => moveNote(access, id, moveRequest.parse(await readJson(request))),
  trash: (access, id) => trashNote(access, id),
  restore: (access, id) => restoreNote(access, id),
};

async function changeNote({ request, access, args }: Call): Promise<Response> {
  const note = await NOTE_ACTIONS[args[1]!]!(access, args[0]!, request);
  const [row] = await noteRowViews([note]);
  return json({ ok: true, note: row });
}

const ROUTES: Route[] = [
  ["POST", /^\/capture$/, captureText],
  ["POST", /^\/capture\/file$/, captureUpload],
  ["GET", /^\/workspaces$/, listWorkspaces],
  ["GET", /^\/containers$/, listActiveContainers],
  ["GET", /^\/brief$/, showBrief],
  ["GET", /^\/recall$/, searchNotes],
  ["GET", /^\/notes$/, listNotePage],
  ["GET", /^\/notes\/([^/]+)$/, showNote],
  ["POST", new RegExp(`^/notes/([^/]+)/(${Object.keys(NOTE_ACTIONS).join("|")})$`), changeNote],
];

async function route(request: Request, access: Access): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/v1/, "").replace(/\/+$/, "") || "/";
  for (const [method, pattern, handle] of ROUTES) {
    const match = pattern.exec(path);
    if (!match) continue;
    if (request.method !== method) return fail(405, "method_not_allowed", `Use ${method}`, { Allow: method });
    return handle({ request, access, query: url.searchParams, args: match.slice(1).map(decodeURIComponent) });
  }
  if (request.method !== "GET") return fail(405, "method_not_allowed", "Use GET", { Allow: "GET" });
  return fail(404, "not_found", `No route for ${path}`);
}
