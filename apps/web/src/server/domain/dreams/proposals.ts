import { and, count, desc, eq, inArray, lt, ne, sql, type SQL } from "drizzle-orm";
import type { DreamChange, NoteVersions } from "../../../shared/dream.ts";
import { DREAM_IN_PROGRESS, isDreamInProgress, type DreamStatus } from "../../../shared/enums.ts";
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
 * Stores the proposal unless its key is taken by another status than stale. A stale proposal made no change and its
 * notes moved on, so the new one takes its place under a new id: a client holding the old id never applies content it
 * did not see. Returns whether the proposal was stored.
 */
export async function insertDream(dream: NewDream): Promise<boolean> {
  const stored = await db()
    .insert(dreamProposals)
    .values({ id: newId("dr"), ...dream })
    .onConflictDoUpdate({
      target: [dreamProposals.workspaceId, dreamProposals.key],
      set: { id: newId("dr"), change: dream.change, reason: dream.reason, basis: dream.basis, status: "pending", applied: null, createdAt: Date.now(), resolvedAt: null },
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

const statusFilter = (status: DreamStatus | readonly DreamStatus[] | undefined) =>
  status === undefined ? undefined : typeof status === "string" ? eq(dreamProposals.status, status) : inArray(dreamProposals.status, [...status]);

export async function listDreams(
  access: Access,
  filter: { workspace?: string | undefined; status?: DreamStatus | readonly DreamStatus[] | undefined } = {},
): Promise<DreamView[]> {
  const scope = await readScope(access, filter.workspace);
  if (scope.length === 0) return [];
  const rows = await db()
    .select()
    .from(dreamProposals)
    .where(and(inArray(dreamProposals.workspaceId, scope), statusFilter(filter.status)))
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

/**
 * The status machine. apply goes pending -> applying -> applied and revert goes applied -> reverting -> reverted; the
 * request that wins the claim into `during` is the only one that touches notes. Dismiss moves in one step.
 */
const MOVES: Record<DreamAction, { from: DreamStatus; during?: DreamStatus; to: DreamStatus }> = {
  apply: { from: "pending", during: "applying", to: "applied" },
  dismiss: { from: "pending", to: "dismissed" },
  revert: { from: "applied", during: "reverting", to: "reverted" },
};

/** A claim older than this belongs to a worker that died, and is settled. */
const CLAIM_TIMEOUT_MS = 10 * 60 * 1000;

const STALE = "The notes changed since this proposal was made, so it is stale. Nothing was changed.";

/** Moves the row from `from` to `to` only while it is still in `from`, so a second click or a second client does nothing twice. A claim stamps `resolvedAt`, which dates it. */
async function move(id: string, from: DreamStatus, to: DreamStatus, changes: { applied?: NoteVersions | null } = {}): Promise<DreamProposal | undefined> {
  return db()
    .update(dreamProposals)
    .set({ ...changes, status: to, resolvedAt: to === "pending" ? null : Date.now() })
    .where(and(eq(dreamProposals.id, id), eq(dreamProposals.status, from)))
    .returning()
    .get();
}

const hasRecorded = (row: DreamProposal) => Object.keys(row.applied ?? {}).length > 0;

/**
 * Settles a claim older than CLAIM_TIMEOUT_MS: an apply keeps what it recorded (so 되돌리기 can undo it) or goes back to
 * pending, and a revert goes back to applied with the notes it has not undone. Matches the claim's own timestamp, so a
 * newer claim on the same row is left alone.
 */
async function settle(row: DreamProposal): Promise<DreamProposal> {
  if (!isDreamInProgress(row.status) || row.resolvedAt === null || row.resolvedAt > Date.now() - CLAIM_TIMEOUT_MS) return row;
  const pending = row.status === "applying" && !hasRecorded(row);
  const settled = await db()
    .update(dreamProposals)
    .set({ status: pending ? "pending" : "applied", ...(pending ? { applied: null, resolvedAt: null } : { resolvedAt: Date.now() }) })
    .where(and(eq(dreamProposals.id, row.id), eq(dreamProposals.status, row.status), eq(dreamProposals.resolvedAt, row.resolvedAt)))
    .returning()
    .get();
  return settled ?? current(row.id);
}

/** The nightly pass settles every abandoned claim, so a proposal nobody opens does not stay in progress. */
export async function settleStuckDreams(): Promise<void> {
  const stuck = await db()
    .select()
    .from(dreamProposals)
    .where(and(inArray(dreamProposals.status, [...DREAM_IN_PROGRESS]), lt(dreamProposals.resolvedAt, Date.now() - CLAIM_TIMEOUT_MS)));
  for (const row of stuck) await settle(row);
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

/** Writes `applied` for the row only while it is still in `status`; a row that left it was settled or moved by someone else, so the caller must stop. */
async function editApplied(id: string, status: DreamStatus, applied: SQL, gone: string): Promise<void> {
  const edited = await db()
    .update(dreamProposals)
    .set({ applied })
    .where(and(eq(dreamProposals.id, id), eq(dreamProposals.status, status)))
    .returning({ id: dreamProposals.id });
  if (edited.length === 0) throw conflict(gone);
}

const recorder = (id: string): Recorder => (noteId, version) =>
  editApplied(
    id,
    "applying",
    sql`json_set(coalesce(${dreamProposals.applied}, '{}'), ${appliedPath(noteId)}, ${version})`,
    "This proposal is no longer being applied, so it stopped writing.",
  );

const forgetter = (id: string): Forget => (noteId) =>
  editApplied(id, "reverting", sql`json_remove(${dreamProposals.applied}, ${appliedPath(noteId)})`, "This proposal is no longer being reverted, so it stopped undoing.");

export async function resolveDream(access: Access, id: string, action: DreamAction): Promise<DreamProposal> {
  assertCanWrite(access);
  const found = await db().select().from(dreamProposals).where(eq(dreamProposals.id, id)).get();
  if (!found) throw notFound(`Proposal ${id}`);
  assertCanRead(access, found.workspaceId);
  const row = await settle(found);
  const { from, during, to } = MOVES[action];
  if (row.status === to || row.status === during) return row;
  if (row.status !== from) {
    throw conflict(isDreamInProgress(row.status) ? `This proposal is ${row.status}. Try again in a moment.` : `This proposal is ${row.status}, so it cannot be ${to}`);
  }

  if (action === "dismiss") return (await move(id, from, to)) ?? (await current(id));
  return action === "apply" ? applyDream(access, row) : revertDream(access, row);
}

/**
 * Claims the proposal as applying with nothing recorded, then lets the handler record each note as it writes it. Done,
 * it is applied. An error after a write leaves it applied, so 되돌리기 undoes what was written; an error before any
 * write puts it back to pending. Every move out of applying is conditional, so a row someone else settled stays as they left it.
 */
async function applyDream(access: Access, row: DreamProposal): Promise<DreamProposal> {
  if (await changedSince(row.basis)) {
    await move(row.id, "pending", "stale");
    throw conflict(STALE);
  }
  if (!(await move(row.id, "pending", "applying", { applied: {} }))) return current(row.id);
  let fits: boolean;
  try {
    fits = await handlerOf(row.change).apply(access, row.workspaceId, row.change, row.basis, recorder(row.id));
  } catch (error) {
    if (hasRecorded(await current(row.id))) await move(row.id, "applying", "applied");
    else await move(row.id, "applying", "pending", { applied: null });
    throw error;
  }
  if (!fits) {
    await move(row.id, "applying", "stale", { applied: null });
    throw conflict(STALE);
  }
  return (await move(row.id, "applying", "applied")) ?? current(row.id);
}

/**
 * Claims the proposal as reverting, undoes the notes still in `applied`, and drops each from the row as it goes. Done,
 * it is reverted; an error puts it back to applied with the notes not yet undone, so a retry finishes the rest.
 */
async function revertDream(access: Access, row: DreamProposal): Promise<DreamProposal> {
  if (await changedSince(row.applied ?? {})) {
    throw conflict("A note changed after this proposal was applied, so reverting would undo that edit. Nothing was changed.");
  }
  const claimed = await move(row.id, "applied", "reverting");
  if (!claimed) return current(row.id);
  try {
    await handlerOf(claimed.change).revert(access, claimed.change, claimed.applied ?? {}, forgetter(row.id));
  } catch (error) {
    await move(row.id, "reverting", "applied");
    throw error;
  }
  return (await move(row.id, "reverting", "reverted")) ?? current(row.id);
}

async function current(id: string): Promise<DreamProposal> {
  const row = await db().select().from(dreamProposals).where(eq(dreamProposals.id, id)).get();
  if (!row) throw notFound(`Proposal ${id}`);
  return row;
}
