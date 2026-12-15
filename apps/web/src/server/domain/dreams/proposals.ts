import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import type { DreamChange, NoteVersions } from "../../../shared/dream.ts";
import type { DreamStatus } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { dreamProposals, notes, type DreamProposal } from "../../db/schema.ts";
import { newId } from "../../lib/ids.ts";
import { assertCanRead, assertCanWrite, canRead, readScope, type Access } from "../access.ts";
import { conflict, notFound } from "../errors.ts";
import { countHolders, handlerOf, type Forget, type Recorder } from "./kinds.ts";

const LIST_LIMIT = 50;

export interface NewDream {
  workspaceId: string;
  key: string;
  change: DreamChange;
  reason: string;
  basis: NoteVersions;
}

/** One pair costs a handful of queries, a retag a few more; a nightly phase stops with this many D1 queries left so the rest of the run can finish. */
export const QUERY_RESERVE = 20;

/**
 * Stores the proposal unless its key is taken by a pending, applied, dismissed, or reverted one. A stale proposal
 * made no change and its notes moved on, so the new one takes its place. Returns whether the proposal was stored.
 */
export async function insertDream(dream: NewDream): Promise<boolean> {
  const stored = await db()
    .insert(dreamProposals)
    .values({ id: newId("dr"), ...dream })
    .onConflictDoUpdate({
      target: [dreamProposals.workspaceId, dreamProposals.key],
      set: { change: dream.change, reason: dream.reason, basis: dream.basis, status: "pending", applied: null, createdAt: Date.now(), resolvedAt: null },
      setWhere: eq(dreamProposals.status, "stale"),
    })
    .returning({ id: dreamProposals.id });
  return stored.length > 0;
}

const notStale = ne(dreamProposals.status, "stale");

export async function dreamExists(workspaceId: string, key: string): Promise<boolean> {
  const row = await db()
    .select({ id: dreamProposals.id })
    .from(dreamProposals)
    .where(and(eq(dreamProposals.workspaceId, workspaceId), eq(dreamProposals.key, key), notStale))
    .get();
  return row !== undefined;
}

/** The keys a night need not propose again, in one query. */
export async function dreamKeys(workspaceId: string): Promise<Set<string>> {
  const rows = await db().select({ key: dreamProposals.key }).from(dreamProposals).where(and(eq(dreamProposals.workspaceId, workspaceId), notStale));
  return new Set(rows.map((r) => r.key));
}

export async function countPendingDreams(workspaceIds: readonly string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  const row = await db()
    .select({ n: count() })
    .from(dreamProposals)
    .where(and(inArray(dreamProposals.workspaceId, [...workspaceIds]), eq(dreamProposals.status, "pending")))
    .get();
  return row?.n ?? 0;
}

export interface DreamView extends DreamProposal {
  titles: Record<string, string>;
  /** For a retag, how many notes hold a tag it rewrites right now. */
  affected: number | null;
}

export async function listDreams(access: Access, filter: { workspace?: string | undefined; status?: DreamStatus | undefined } = {}): Promise<DreamView[]> {
  const scope = await readScope(access, filter.workspace);
  if (scope.length === 0) return [];
  const rows = await db()
    .select()
    .from(dreamProposals)
    .where(and(inArray(dreamProposals.workspaceId, scope), filter.status ? eq(dreamProposals.status, filter.status) : undefined))
    .orderBy(desc(dreamProposals.createdAt))
    .limit(LIST_LIMIT);
  const ids = [...new Set(rows.flatMap((r) => handlerOf(r.change).noteIds(r.change)))];
  const titled = ids.length
    ? await db()
        .select({ id: notes.id, title: notes.title, content: notes.content, workspaceId: notes.workspaceId })
        .from(notes)
        .where(sql`${notes.id} in (select value from json_each(${JSON.stringify(ids)}))`)
    : [];
  const titles = new Map(titled.filter((n) => canRead(access, n.workspaceId)).map((n) => [n.id, n.title || n.content.slice(0, 60)]));
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      titles: Object.fromEntries(handlerOf(row.change).noteIds(row.change).map((id) => [id, titles.get(id) ?? id])),
      affected: row.change.kind === "retag" ? await countHolders(row.workspaceId, row.change.from) : null,
    })),
  );
}

export const DREAM_ACTIONS = ["apply", "dismiss", "revert"] as const;
export type DreamAction = (typeof DREAM_ACTIONS)[number];

const MOVES: Record<DreamAction, { from: DreamStatus; to: DreamStatus }> = {
  apply: { from: "pending", to: "applied" },
  dismiss: { from: "pending", to: "dismissed" },
  revert: { from: "applied", to: "reverted" },
};

const STALE = "The notes changed since this proposal was made, so it is stale. Nothing was changed.";

/** Moves the row from `from` to `to` only while it is still in `from`, so a second click or a second client does nothing twice. */
async function move(id: string, from: DreamStatus, to: DreamStatus, changes: { applied?: NoteVersions | null } = {}): Promise<DreamProposal | undefined> {
  return db()
    .update(dreamProposals)
    .set({ ...changes, status: to, resolvedAt: to === "pending" ? null : Date.now() })
    .where(and(eq(dreamProposals.id, id), eq(dreamProposals.status, from)))
    .returning()
    .get();
}

async function versionsOf(ids: readonly string[]): Promise<Map<string, { version: number; trashed: boolean }>> {
  if (ids.length === 0) return new Map();
  const rows = await db()
    .select({ id: notes.id, version: notes.version, deletedAt: notes.deletedAt })
    .from(notes)
    .where(sql`${notes.id} in (select value from json_each(${JSON.stringify(ids)}))`);
  return new Map(rows.map((r) => [r.id, { version: r.version, trashed: r.deletedAt !== null }]));
}

async function changedSince(versions: NoteVersions): Promise<boolean> {
  const now = await versionsOf(Object.keys(versions));
  return Object.entries(versions).some(([id, version]) => {
    const note = now.get(id);
    return !note || note.trashed || note.version !== version;
  });
}

const appliedPath = (noteId: string) => `$."${noteId}"`;

const recorder = (id: string): Recorder => async (noteId, version) => {
  await db()
    .update(dreamProposals)
    .set({ applied: sql`json_set(coalesce(${dreamProposals.applied}, '{}'), ${appliedPath(noteId)}, ${version})` })
    .where(eq(dreamProposals.id, id));
};

const forgetter = (id: string): Forget => async (noteId) => {
  await db()
    .update(dreamProposals)
    .set({ applied: sql`json_remove(${dreamProposals.applied}, ${appliedPath(noteId)})` })
    .where(eq(dreamProposals.id, id));
};

export async function resolveDream(access: Access, id: string, action: DreamAction): Promise<DreamProposal> {
  assertCanWrite(access);
  const row = await db().select().from(dreamProposals).where(eq(dreamProposals.id, id)).get();
  if (!row) throw notFound(`Proposal ${id}`);
  assertCanRead(access, row.workspaceId);
  const { from, to } = MOVES[action];
  if (row.status === to) return row;
  if (row.status !== from) throw conflict(`This proposal is ${row.status}, so it cannot be ${to}`);

  if (action === "dismiss") return (await move(id, from, to)) ?? (await current(id));
  return action === "apply" ? applyDream(access, row) : revertDream(access, row);
}

/**
 * Claims the proposal as applied with nothing recorded, then lets the handler record each note as it writes it. An
 * error after a write leaves the proposal applied, so 되돌리기 undoes what was written; an error before any write puts it back.
 */
async function applyDream(access: Access, row: DreamProposal): Promise<DreamProposal> {
  if (await changedSince(row.basis)) {
    await move(row.id, "pending", "stale");
    throw conflict(STALE);
  }
  if (!(await move(row.id, "pending", "applied", { applied: {} }))) return current(row.id);
  let fits: boolean;
  try {
    fits = await handlerOf(row.change).apply(access, row.workspaceId, row.change, row.basis, recorder(row.id));
  } catch (error) {
    if (Object.keys((await current(row.id)).applied ?? {}).length === 0) await move(row.id, "applied", "pending", { applied: null });
    throw error;
  }
  if (!fits) {
    await move(row.id, "applied", "stale", { applied: null });
    throw conflict(STALE);
  }
  return current(row.id);
}

/** Undoes the notes still in `applied`, dropping each from the row as it goes, so a failed revert can be retried and only then is the proposal reverted. */
async function revertDream(access: Access, row: DreamProposal): Promise<DreamProposal> {
  const applied = row.applied ?? {};
  if (await changedSince(applied)) {
    throw conflict("A note changed after this proposal was applied, so reverting would undo that edit. Nothing was changed.");
  }
  await handlerOf(row.change).revert(access, row.change, applied, forgetter(row.id));
  return (await move(row.id, "applied", "reverted")) ?? current(row.id);
}

async function current(id: string): Promise<DreamProposal> {
  const row = await db().select().from(dreamProposals).where(eq(dreamProposals.id, id)).get();
  if (!row) throw notFound(`Proposal ${id}`);
  return row;
}
