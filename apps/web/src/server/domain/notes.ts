import { waitUntil } from "cloudflare:workers";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, or, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { CALENDAR_NOTE_SOURCES } from "../../shared/enums.ts";
import { nameKey } from "../../shared/names.ts";
import { seoulMinute } from "../../shared/seoul.ts";
import { hasLlm } from "../ai/llm.ts";
import { db } from "../db/client.ts";
import {
  containers,
  events,
  inboxNote,
  links,
  noteVersions,
  notes,
  workspaces,
  type Container,
  type Link,
  type Note,
  type NoteKind,
  type NoteStatus,
} from "../db/schema.ts";
import { newId, seededId } from "../lib/ids.ts";
import { listNoteSources, type NoteSourceSummary } from "../tools/sources.ts";
import { assertCanRead, assertCanWrite, canRead, readScope, resolveWorkspace, type Access } from "./access.ts";
import { conflict, invalid, notFound } from "./errors.ts";
import { ensureContainer } from "./organize.ts";

export const MAX_CONTENT_CHARS = 100_000;
const MAX_TAGS = 32;
const DAY = 86_400_000;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

export interface CaptureInput {
  content: string;
  title?: string;
  workspace?: string;
  container?: string;
  kind?: NoteKind;
  status?: NoteStatus;
  tags?: string[];
  dueAt?: number | null;
  source?: string;
  externalUrl?: string | null;
  createdAt?: number;
  /** The whole text a summarized note stands for (a mail); its first enrichment reads it instead of fetching it. Never stored. */
  original?: string;
}

export interface NotePatch {
  title?: string;
  content?: string;
  kind?: NoteKind;
  status?: NoteStatus;
  tags?: string[];
  dueAt?: number | null;
  doneAt?: number | null;
  pinned?: boolean;
  summary?: string;
  highlights?: string[];
}

type NoteChanges = Partial<
  Pick<
    Note,
    | "title"
    | "content"
    | "kind"
    | "status"
    | "tags"
    | "dueAt"
    | "doneAt"
    | "pinned"
    | "summary"
    | "highlights"
    | "workspaceId"
    | "containerId"
    | "suggestion"
  >
>;

export interface NoteDetail {
  note: Note;
  workspace: { id: string; slug: string; name: string };
  container: Container | null;
  links: Array<Link & { other: Pick<Note, "id" | "title" | "kind" | "workspaceId"> }>;
  sources: NoteSourceSummary[];
}

export function normalizeTags(tags: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  for (const raw of tags ?? []) {
    const tag = raw.trim().replace(/^#/, "").toLowerCase().slice(0, 64);
    if (tag) seen.add(tag);
  }
  return [...seen].slice(0, MAX_TAGS);
}

function assertContent(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) throw invalid("Content is empty");
  if (trimmed.length > MAX_CONTENT_CHARS) throw invalid(`Content exceeds ${MAX_CONTENT_CHARS} characters`);
  if (trimmed.includes("\u0000")) throw invalid("Content contains a NUL character");
  return trimmed;
}

export async function resolveContainer(scope: string | readonly string[], ref: string | null | undefined): Promise<Container | null> {
  const key = ref?.trim();
  if (!key || key.toLowerCase() === "inbox") return null;
  const workspaceIds = typeof scope === "string" ? [scope] : [...scope];
  const rows = workspaceIds.length
    ? await db().select().from(containers).where(inArray(containers.workspaceId, workspaceIds))
    : [];
  const byId = rows.find((r) => r.id === key);
  if (byId) return byId;
  const keyed = nameKey(key);
  const byName = rows.filter((r) => nameKey(r.name) === keyed);
  if (byName.length === 0) throw notFound(`Container "${key}"`);
  if (byName.length > 1) throw invalid(`Several containers are named "${key}"; pass the workspace too, or use the container id`);
  return byName[0]!;
}

function actorLabel(access: Access): string {
  return access.client ? `${access.channel}:${access.client}` : access.channel;
}

export function eventValues(access: Access, note: Pick<Note, "id" | "workspaceId">, action: string, detail: Record<string, unknown> = {}) {
  return {
    id: newId("ev"),
    noteId: note.id,
    workspaceId: note.workspaceId,
    actor: actorLabel(access),
    action,
    detail,
    createdAt: Date.now(),
  };
}

function scheduleEnrichment(noteId: string, original?: string) {
  waitUntil(
    import("./enrich.ts")
      .then(({ enrichNote }) => enrichNote(noteId, { original }))
      .catch((error: unknown) => console.error("enrich failed", noteId, error)),
  );
}

export async function captureNote(access: Access, input: CaptureInput, fixedId?: string): Promise<Note> {
  assertCanWrite(access);
  const content = assertContent(input.content);
  const workspace = await resolveWorkspace(access, input.workspace, "write");
  const container = await resolveContainer(workspace.id, input.container);
  const now = Date.now();
  const id = fixedId ?? newId("n", input.createdAt ?? now);
  const [inserted] = await db().batch([
    db()
      .insert(notes)
      .values({
        id,
        workspaceId: workspace.id,
        containerId: container?.id ?? null,
        title: input.title?.trim().slice(0, 200) ?? "",
        content,
        kind: input.kind ?? "note",
        status: input.status ?? "canonical",
        tags: normalizeTags(input.tags),
        source: input.source ?? access.channel,
        client: access.client,
        externalUrl: input.externalUrl ?? null,
        dueAt: input.dueAt ?? null,
        createdAt: input.createdAt ?? now,
        updatedAt: now,
      })
      .returning(),
    db().insert(events).values(eventValues(access, { id, workspaceId: workspace.id }, "created")),
  ]);
  scheduleEnrichment(id, input.original);
  return inserted[0]!;
}

/** A client's name for one capture: `key` makes sending it again safe, and `at` is when the user made it. */
export interface CaptureKey {
  key: string;
  at: number;
}

const captureId = (key: string) => seededId("n", `capture:${key.toLowerCase()}`);

/** The id of the note an earlier capture with this key made, however it was changed or trashed since. */
export async function findCapture(access: Access, key: string): Promise<string | null> {
  assertCanWrite(access);
  const id = await captureId(key);
  const row = await db().select({ workspaceId: notes.workspaceId }).from(notes).where(eq(notes.id, id)).get();
  if (!row) return null;
  assertCanRead(access, row.workspaceId);
  return id;
}

/** `captureNote`, except that a key already used answers with its note and writes nothing. */
export async function captureNoteOnce(access: Access, input: CaptureInput, once: CaptureKey | undefined): Promise<{ id: string; created: boolean }> {
  if (!once) return { id: (await captureNote(access, input)).id, created: true };
  const earlier = await findCapture(access, once.key);
  if (earlier) return { id: earlier, created: false };
  if (once.at > Date.now() + MAX_CLOCK_SKEW_MS) throw invalid("The capture time is in the future; check the device's clock");
  try {
    const note = await captureNote(access, { ...input, createdAt: once.at }, await captureId(once.key));
    return { id: note.id, created: true };
  } catch (error) {
    // Two sends of one key can both find nothing. The primary key lets one insert, and D1 rolls the other's whole batch back.
    const winner = await findCapture(access, once.key);
    if (winner) return { id: winner, created: false };
    throw error;
  }
}

export async function loadNote(access: Access, id: string): Promise<Note> {
  const row = await db().select().from(notes).where(eq(notes.id, id)).get();
  if (!row) throw notFound(`Note ${id}`);
  assertCanRead(access, row.workspaceId);
  return row;
}

export async function getNoteDetail(access: Access, id: string): Promise<NoteDetail> {
  const note = await loadNote(access, id);
  const [workspace, container, outgoing, incoming, sources] = await Promise.all([
    db().select({ id: workspaces.id, slug: workspaces.slug, name: workspaces.name }).from(workspaces).where(eq(workspaces.id, note.workspaceId)).get(),
    note.containerId ? db().select().from(containers).where(eq(containers.id, note.containerId)).get() : undefined,
    db().select().from(links).where(eq(links.sourceId, id)),
    db().select().from(links).where(eq(links.targetId, id)),
    listNoteSources(id),
  ]);
  if (!workspace) throw notFound(`Workspace ${note.workspaceId}`);
  const all = [...outgoing, ...incoming];
  const otherIds = [...new Set(all.map((l) => (l.sourceId === id ? l.targetId : l.sourceId)))];
  const others = otherIds.length
    ? await db()
        .select({ id: notes.id, title: notes.title, kind: notes.kind, workspaceId: notes.workspaceId })
        .from(notes)
        .where(and(inArray(notes.id, otherIds), isNull(notes.deletedAt)))
    : [];
  const byId = new Map(others.filter((o) => canRead(access, o.workspaceId)).map((o) => [o.id, o]));
  return {
    note,
    workspace,
    container: container ?? null,
    links: all.flatMap((l) => {
      const other = byId.get(l.sourceId === id ? l.targetId : l.sourceId);
      return other ? [{ ...l, other }] : [];
    }),
    sources,
  };
}

const STALE_MESSAGE = "This note changed since you opened it; reload and try again";

/**
 * Lets a caller make a write depend on a row of its own. The note changes only while `holds` is true, and `record`
 * runs in the same batch right after the note update, matching only when the target row was written at the new version.
 */
export interface WriteGuard {
  holds: SQL;
  record?: (noteId: string, version: number, writeToken: string) => BatchItem<"sqlite">;
  /** Called after the batch when the guarded write landed, so a caller can commit bookkeeping it built the record from. */
  landed?: (noteId: string, version: number) => void;
}

interface WriteOptions {
  expectedVersion?: number;
  snapshotReason?: string;
  guard?: WriteGuard;
}

export async function writeNote(
  access: Access,
  note: Note,
  changes: NoteChanges,
  reason: string,
  { expectedVersion, snapshotReason = reason, guard }: WriteOptions = {},
): Promise<Note> {
  assertCanWrite(access);
  if (note.deletedAt) throw invalid("Restore the note from the trash before changing it");
  if (expectedVersion !== undefined && expectedVersion !== note.version) throw conflict(STALE_MESSAGE);

  const differs = (key: keyof NoteChanges) =>
    changes[key] !== undefined && JSON.stringify(changes[key]) !== JSON.stringify(note[key]);
  const reEnrich = differs("content") || differs("title") || differs("workspaceId");
  const staleDistillation = differs("content") && !differs("summary") && !differs("highlights") && hasLlm();
  const derived: Partial<Note> = {
    ...(reEnrich ? { enrichState: "pending", enrichAttempts: 0 } : {}),
    ...(differs("workspaceId") ? { suggestion: null } : {}),
    ...(staleDistillation ? { summary: "", highlights: [] } : {}),
    ...(differs("dueAt") ? { remindedAt: null } : {}),
  };

  const nextVersion = note.version + 1;
  const writeToken = newId("w");
  const update = db()
    .update(notes)
    .set({ ...changes, ...derived, version: nextVersion, writeToken, updatedAt: Date.now() })
    .where(and(eq(notes.id, note.id), eq(notes.version, note.version), guard?.holds))
    .returning();
  const event = db()
    .insert(events)
    .values(eventValues(access, note, reason, { fields: Object.keys(changes) }))
    .returning({ id: events.id });
  const snapshot = db()
    .insert(noteVersions)
    .values({
      noteId: note.id,
      version: note.version,
      title: note.title,
      content: note.content,
      tags: note.tags,
      status: note.status,
      kind: note.kind,
      containerId: note.containerId,
      workspaceId: note.workspaceId,
      dueAt: note.dueAt,
      doneAt: note.doneAt,
      pinned: note.pinned,
      summary: note.summary,
      highlights: note.highlights,
      reason: snapshotReason,
      actor: actorLabel(access),
      createdAt: Date.now(),
    })
    .onConflictDoNothing()
    .returning({ id: noteVersions.id });
  const record = guard?.record ? guard.record(note.id, nextVersion, writeToken) : undefined;
  const cleanup = async (eventId: string | undefined, snapshotId: number | undefined) => {
    if (eventId !== undefined) await db().delete(events).where(eq(events.id, eventId));
    if (snapshotId !== undefined) await db().delete(noteVersions).where(eq(noteVersions.id, snapshotId));
  };
  if (record) {
    const [updated, , insertedEvent, insertedSnapshot] = await db().batch([update, record, event, snapshot]);
    const row = updated[0];
    if (!row) {
      await cleanup(insertedEvent[0]?.id, insertedSnapshot[0]?.id);
      throw conflict(STALE_MESSAGE);
    }
    guard?.landed?.(note.id, nextVersion);
    if (reEnrich) scheduleEnrichment(note.id);
    return row;
  }
  const [updated, insertedEvent, insertedSnapshot] = await db().batch([update, event, snapshot]);
  const row = updated[0];
  if (!row) {
    await cleanup(insertedEvent[0]?.id, insertedSnapshot[0]?.id);
    throw conflict(STALE_MESSAGE);
  }
  if (reEnrich) scheduleEnrichment(note.id);
  return row;
}

export async function updateNote(access: Access, id: string, patch: NotePatch, expectedVersion?: number): Promise<Note> {
  const note = await loadNote(access, id);
  const changes: NoteChanges = {};
  if (patch.content !== undefined) changes.content = assertContent(patch.content);
  if (patch.title !== undefined) changes.title = patch.title.trim().slice(0, 200);
  if (patch.kind !== undefined) changes.kind = patch.kind;
  if (patch.status !== undefined) changes.status = patch.status;
  if (patch.tags !== undefined) changes.tags = normalizeTags(patch.tags);
  if (patch.dueAt !== undefined) changes.dueAt = patch.dueAt;
  if (patch.doneAt !== undefined) changes.doneAt = patch.doneAt;
  if (patch.pinned !== undefined) changes.pinned = patch.pinned;
  if (patch.summary !== undefined) changes.summary = patch.summary;
  if (patch.highlights !== undefined) changes.highlights = patch.highlights;
  if (Object.keys(changes).length === 0) {
    if (expectedVersion !== undefined && expectedVersion !== note.version) throw conflict(STALE_MESSAGE);
    return note;
  }
  return writeNote(access, note, changes, "update", { expectedVersion });
}

export async function appendToNote(access: Access, id: string, text: string): Promise<Note> {
  const note = await loadNote(access, id);
  const addition = assertContent(text);
  const stamp = seoulMinute(Date.now()).replace("T", " ");
  return writeNote(access, note, { content: assertContent(`${note.content}\n\n[${stamp}] ${addition}`) }, "append");
}

export async function moveNote(access: Access, id: string, target: { workspace?: string; container?: string | null }): Promise<Note> {
  const note = await loadNote(access, id);
  const workspaceId = target.workspace ? (await resolveWorkspace(access, target.workspace, "write")).id : note.workspaceId;
  let containerId = workspaceId === note.workspaceId ? note.containerId : null;
  if (target.container !== undefined) containerId = (await resolveContainer(workspaceId, target.container))?.id ?? null;
  return writeNote(access, note, { workspaceId, containerId }, "move");
}

export async function acceptSuggestion(access: Access, id: string): Promise<Note> {
  const note = await loadNote(access, id);
  const suggestion = note.suggestion;
  if (!suggestion) throw invalid("No suggestion to accept");
  assertCanWrite(access);
  // Checked before a new container is made, so a trashed note never leaves an empty one behind.
  if (note.deletedAt) throw invalid("Restore the note from the trash before changing it");
  const containerId =
    suggestion.type === "existing"
      ? ((await resolveContainer(note.workspaceId, suggestion.containerId))?.id ?? null)
      : (await ensureContainer(access, note.workspaceId, suggestion.container)).container.id;
  return writeNote(access, note, { containerId, suggestion: null }, "move");
}

export const TRANSITION_ACTIONS = ["done", "reopen", "snooze", "clear_due", "deprecate", "confirm"] as const;
type TransitionAction = (typeof TRANSITION_ACTIONS)[number];

const TRANSITIONS: Record<TransitionAction, (dueAt: number | undefined) => NoteChanges> = {
  done: () => ({ doneAt: Date.now() }),
  reopen: () => ({ doneAt: null }),
  snooze: (dueAt) => ({ dueAt: dueAt ?? Date.now() + DAY }),
  clear_due: () => ({ dueAt: null }),
  deprecate: () => ({ status: "deprecated" }),
  confirm: () => ({ status: "canonical" }),
};

export async function transitionNote(access: Access, id: string, action: TransitionAction, dueAt?: number): Promise<Note> {
  const note = await loadNote(access, id);
  return writeNote(access, note, TRANSITIONS[action](dueAt), "resolve");
}

/** With `expectedVersion` or a `guard`, a note that moved on or a guard that no longer holds raises a conflict instead of trashing. */
export async function trashNote(access: Access, id: string, { expectedVersion, guard }: Pick<WriteOptions, "expectedVersion" | "guard"> = {}): Promise<Note> {
  assertCanWrite(access);
  const note = await loadNote(access, id);
  if (note.deletedAt) return note;
  if (expectedVersion !== undefined && expectedVersion !== note.version) throw conflict(STALE_MESSAGE);
  const [trashed, insertedEvent] = await db().batch([
    db()
      .update(notes)
      .set({ deletedAt: Date.now() })
      .where(and(eq(notes.id, id), isNull(notes.deletedAt), expectedVersion === undefined ? undefined : eq(notes.version, expectedVersion), guard?.holds))
      .returning(),
    db().insert(events).values(eventValues(access, note, "trashed")).returning({ id: events.id }),
  ]);
  const row = trashed[0];
  if (!row) {
    if (insertedEvent[0]) await db().delete(events).where(eq(events.id, insertedEvent[0].id));
    if (expectedVersion !== undefined || guard) throw conflict(STALE_MESSAGE);
  }
  waitUntil(import("./vectors.ts").then(({ deleteNoteVectors }) => deleteNoteVectors(note.id, note.vectorCount)));
  return row ?? note;
}

export async function restoreNote(access: Access, id: string): Promise<Note> {
  assertCanWrite(access);
  const note = await loadNote(access, id);
  if (!note.deletedAt) return note;
  const [restored, insertedEvent] = await db().batch([
    db()
      .update(notes)
      .set({ deletedAt: null, enrichState: "pending", enrichAttempts: 0 })
      .where(and(eq(notes.id, id), isNotNull(notes.deletedAt)))
      .returning(),
    db().insert(events).values(eventValues(access, note, "restored")).returning({ id: events.id }),
  ]);
  if (!restored[0] && insertedEvent[0]) await db().delete(events).where(eq(events.id, insertedEvent[0].id));
  scheduleEnrichment(id);
  return restored[0] ?? note;
}

export interface NoteFilter {
  workspace?: string;
  container?: string;
  kind?: NoteKind;
  status?: NoteStatus;
  tag?: string;
  trashed?: boolean;
  /** Only open notes with a due date, without the calendar events that have started. */
  dueOnly?: boolean;
}

export interface CompiledFilter {
  workspaceIds: string[];
  where: SQL;
  tag?: string;
}

export async function compileNoteFilter(access: Access, filter: NoteFilter): Promise<CompiledFilter | null> {
  const workspaceIds = await readScope(access, filter.workspace);
  if (workspaceIds.length === 0) return null;
  const where: SQL[] = [inArray(notes.workspaceId, workspaceIds), filter.trashed ? isNotNull(notes.deletedAt) : isNull(notes.deletedAt)];
  if (filter.container) {
    const container = await resolveContainer(workspaceIds, filter.container);
    where.push(container ? eq(notes.containerId, container.id) : inboxNote);
  }
  if (filter.kind) where.push(eq(notes.kind, filter.kind));
  if (filter.status) where.push(eq(notes.status, filter.status));
  if (filter.dueOnly) where.push(isNotNull(notes.dueAt), isNull(notes.doneAt), or(gte(notes.dueAt, Date.now()), notInArray(notes.source, [...CALENDAR_NOTE_SOURCES]))!);
  return { workspaceIds, where: and(...where)!, ...(filter.tag ? { tag: filter.tag.toLowerCase() } : {}) };
}

export interface NoteCursor {
  createdAt: number;
  id: string;
}

export async function listNotes(access: Access, input: NoteFilter & { before?: number; after?: NoteCursor; limit?: number } = {}): Promise<Note[]> {
  const filter = await compileNoteFilter(access, input);
  if (!filter) return [];
  const { after } = input;
  const query = db()
    .select()
    .from(notes)
    .where(
      and(
        filter.where,
        input.before ? lt(notes.createdAt, input.before) : undefined,
        after ? or(lt(notes.createdAt, after.createdAt), and(eq(notes.createdAt, after.createdAt), lt(notes.id, after.id))) : undefined,
      ),
    )
    .orderBy(...(input.dueOnly ? [notes.dueAt] : [desc(notes.createdAt), desc(notes.id)]));
  const limit = Math.min(input.limit ?? 50, 500);
  // Tags are a JSON column matched here, so a tag filter has to read every row before it can cut the list.
  if (!filter.tag) return query.limit(limit);
  return (await query).filter((note) => note.tags.includes(filter.tag!)).slice(0, limit);
}

/** Newest first. The cursor names the last note handed out, so notes that share a millisecond are neither skipped nor repeated. */
export async function pageNotes(
  access: Access,
  { cursor, limit, ...filter }: Omit<NoteFilter, "dueOnly"> & { cursor?: string | undefined; limit: number },
): Promise<{ notes: Note[]; next: string | null }> {
  const rows = await listNotes(access, { ...filter, ...(cursor ? { after: parseCursor(cursor) } : {}), limit: limit + 1 });
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return { notes: page, next: rows.length > limit && last ? `${last.createdAt}:${last.id}` : null };
}

function parseCursor(cursor: string): NoteCursor {
  const match = /^(\d+(?:\.\d+)?):(.+)$/.exec(cursor);
  if (!match) throw invalid("Unknown cursor");
  return { createdAt: Number(match[1]), id: match[2]! };
}
