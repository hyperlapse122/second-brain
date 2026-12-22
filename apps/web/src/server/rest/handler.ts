import { env } from "cloudflare:workers";
import { z } from "zod";
import { NOTE_KINDS, NOTE_STATUSES } from "../db/schema.ts";
import { listAccessibleWorkspaces, type Access } from "../domain/access.ts";
import { brief } from "../domain/brief.ts";
import { requireIsoDate } from "../domain/dates.ts";
import { DomainError, httpStatus, invalid } from "../domain/errors.ts";
import { captureNote, getNoteDetail } from "../domain/notes.ts";
import { recall } from "../domain/recall.ts";
import { resolveToken, TOKEN_PREFIX } from "../domain/tokens.ts";
import { briefView, noteDetailView, recallHitViews } from "../views.ts";

const MAX_BODY_BYTES = 512 * 1024;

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
});

const recallQuery = z.object({
  workspace: z.string().optional(),
  container: z.string().optional(),
  kind: z.enum(NOTE_KINDS).optional(),
  status: z.enum(NOTE_STATUSES).optional(),
  tag: z.string().optional(),
  trashed: z.enum(["true", "false"]).transform((v) => v === "true").optional(),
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

async function route(request: Request, access: Access): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/v1/, "").replace(/\/+$/, "") || "/";
  const q = url.searchParams;
  const only = (method: string) => request.method === method;

  if (path === "/capture") {
    if (!only("POST")) return fail(405, "method_not_allowed", "Use POST", { Allow: "POST" });
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) return fail(413, "too_large", "Body is too large");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw invalid("Body must be JSON");
    }
    const body = captureBody.parse(parsed);
    const note = await captureNote(access, {
      content: body.content,
      title: body.title,
      workspace: body.workspace,
      container: body.container,
      kind: body.kind,
      tags: body.tags,
      dueAt: body.due ? requireIsoDate(body.due) : undefined,
      // "web" marks a dashboard capture, which ingest trusts with the owner's MCP servers; a token cannot claim it.
      source: body.source && body.source !== "web" ? body.source : "api",
      externalUrl: body.url ?? null,
    });
    return json({ ok: true, id: note.id }, 201);
  }

  if (!only("GET")) return fail(405, "method_not_allowed", "Use GET", { Allow: "GET" });

  if (path === "/recall") {
    const query = q.get("q")?.trim();
    if (!query) throw invalid("Query parameter q is required");
    const filter = recallQuery.parse(Object.fromEntries(q));
    const result = await recall(access, { ...filter, query, limit: intParam(q.get("limit"), 8, 30) });
    return json({ ok: true, semantic: result.semantic, hits: await recallHitViews(result) });
  }

  if (path === "/brief") {
    return json({ ok: true, ...(await briefView(await brief(access, q.get("workspace") ?? undefined))) });
  }

  if (path === "/workspaces") {
    const rows = await listAccessibleWorkspaces(access);
    return json({
      ok: true,
      default: access.defaultWorkspaceId,
      canWrite: access.canWrite,
      workspaces: rows.map((w) => ({ id: w.id, slug: w.slug, name: w.name, kind: w.kind, color: w.color, status: w.status })),
    });
  }

  const noteMatch = /^\/notes\/([^/]+)$/.exec(path);
  if (noteMatch) {
    const detail = await getNoteDetail(access, decodeURIComponent(noteMatch[1]!));
    const view = await noteDetailView(detail);
    return json({ ok: true, ...view, note: { ...view.note, url: detail.note.externalUrl } });
  }

  return fail(404, "not_found", `No route for ${path}`);
}
