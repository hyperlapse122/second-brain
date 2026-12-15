import { inArray } from "drizzle-orm";
import { db } from "./db/client.ts";
import { containers, workspaces, type ContainerKind, type Note, type Suggestion } from "./db/schema.ts";
import type { Brief } from "./domain/brief.ts";
import type { NoteDetail } from "./domain/notes.ts";
import type { RecallResult } from "./domain/recall.ts";

export interface NoteView {
  id: string;
  title: string;
  /** Workspace slug. */
  workspace: string;
  /** Container name, or null for the Inbox. */
  container: string | null;
  kind: string;
  status: string;
  tags: string[];
  due: string | null;
  done: string | null;
  created: string;
  updated: string;
  source: string;
  client: string;
  pinned: boolean;
  /** The classifier's suggested container for an Inbox note, until the owner accepts it. */
  suggested: { id: string; name: string } | { new: true; kind: ContainerKind; name: string; description: string } | null;
  summary: string;
  highlights: string[];
  content: string;
}

const HIT_CHARS = 1500;
const ROW_CHARS = 300;

export const iso = (ms: number | null | undefined): string | null => (ms == null ? null : new Date(ms).toISOString());

export function oneLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export const clip = (text: string, max: number): string => text.slice(0, max);

export function clipNotice(text: string, max: number): string {
  return text.length > max ? `\n[truncated: ${text.length - max} more characters; call get with full=true for everything]` : "";
}

function suggestedView(suggestion: Suggestion | null, names: ReadonlyMap<string, string>): NoteView["suggested"] {
  if (!suggestion) return null;
  if (suggestion.type === "existing") return { id: suggestion.containerId, name: names.get(suggestion.containerId) ?? suggestion.containerId };
  const { kind, name, description } = suggestion.container;
  return { new: true, kind, name, description };
}

export async function noteViews(rows: readonly Note[]): Promise<NoteView[]> {
  if (rows.length === 0) return [];
  const workspaceIds = [...new Set(rows.map((n) => n.workspaceId))];
  const containerIds = [...new Set(rows.flatMap((n) => [n.containerId, n.suggestion?.type === "existing" ? n.suggestion.containerId : null].filter((id): id is string => Boolean(id))))];
  const [spaces, boxes] = await Promise.all([
    db().select({ id: workspaces.id, slug: workspaces.slug }).from(workspaces).where(inArray(workspaces.id, workspaceIds)),
    containerIds.length ? db().select({ id: containers.id, name: containers.name }).from(containers).where(inArray(containers.id, containerIds)) : [],
  ]);
  const slug = new Map(spaces.map((w) => [w.id, w.slug]));
  const name = new Map(boxes.map((c) => [c.id, c.name]));
  return rows.map((n) => ({
    id: n.id,
    title: n.title || oneLine(n.content, 80),
    workspace: slug.get(n.workspaceId) ?? n.workspaceId,
    container: n.containerId ? (name.get(n.containerId) ?? n.containerId) : null,
    kind: n.kind,
    status: n.status,
    tags: n.tags,
    due: iso(n.dueAt),
    done: iso(n.doneAt),
    created: new Date(n.createdAt).toISOString(),
    updated: new Date(n.updatedAt).toISOString(),
    source: n.source,
    client: n.client,
    pinned: n.pinned,
    suggested: suggestedView(n.suggestion, name),
    summary: n.summary,
    highlights: n.highlights,
    content: n.content,
  }));
}

export async function noteRowViews(rows: readonly Note[]): Promise<NoteView[]> {
  return (await noteViews(rows)).map((v) => ({ ...v, content: clip(v.content, ROW_CHARS) }));
}

export async function recallHitViews(result: RecallResult) {
  const views = await noteViews(result.hits.map((h) => h.note));
  return result.hits.map((h, i) => ({
    ...views[i]!,
    content: clip(views[i]!.content, HIT_CHARS),
    score: Number(h.score.toFixed(3)),
    matchedBy: h.matchedBy,
    related: h.related,
  }));
}

export async function noteDetailView(detail: NoteDetail) {
  const [view] = await noteViews([detail.note]);
  return {
    note: { ...view!, version: detail.note.version, trashed: detail.note.deletedAt !== null },
    links: detail.links.map((l) => ({
      direction: l.sourceId === detail.note.id ? ("out" as const) : ("in" as const),
      type: l.type,
      provenance: l.provenance,
      id: l.other.id,
      title: l.other.title,
    })),
    sources: detail.sources.map((s) => ({ ...s, fetchedAt: iso(s.fetchedAt) })),
  };
}

export async function briefView(b: Brief) {
  const rows = [...b.overdue, ...b.upcoming, ...b.inbox.oldest, ...(b.latestReview ? [b.latestReview] : [])];
  const byId = new Map((await noteRowViews(rows)).map((v) => [v.id, v]));
  const pick = (list: readonly Note[]) => list.map((n) => byId.get(n.id)!);
  return {
    overdue: pick(b.overdue),
    upcoming: pick(b.upcoming),
    inbox: { count: b.inbox.count, oldest: pick(b.inbox.oldest) },
    staleProjects: b.staleProjects.map((p) => ({ id: p.id, name: p.name, lastActivity: iso(p.lastActivityAt) })),
    latestReview: b.latestReview ? byId.get(b.latestReview.id)! : null,
    capturedThisWeek: b.capturedThisWeek,
    dreams: b.dreams,
  };
}
