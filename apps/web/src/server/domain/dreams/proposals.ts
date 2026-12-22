import { and, count, desc, eq, exists, inArray, like, lt, ne, or } from "drizzle-orm";
import { DREAM_LIST_LIMIT, type DreamChange, type Versions } from "../../../shared/dream.ts";
import { DREAM_IN_PROGRESS, isDreamInProgress, type DreamStatus } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { containers, dreamProposals, notes, type DreamProposal } from "../../db/schema.ts";
import { newId } from "../../lib/ids.ts";
import { assertCanRead, assertCanWrite, canRead, readScope, type Access } from "../access.ts";
import { conflict, DomainError, notFound } from "../errors.ts";
import { wasUndone } from "../history.ts";
import { countHolders, handlerOf, type Claim, type Release } from "./kinds.ts";

const ID_CHUNK = 90;

const chunks = <T>(values: readonly T[]): T[][] => {
  const out: T[][] = [];
  for (let index = 0; index < values.length; index += ID_CHUNK) out.push(values.slice(index, index + ID_CHUNK));
  return out;
};

export interface NewDream {
  workspaceId: string;
  key: string;
  change: DreamChange;
  reason: string;
  basis: Versions;
}

/** A phase starts no more work with fewer D1 queries left than this. A batch of pairs costs about 12. */
export const QUERY_RESERVE = 20;

/**
 * Stores the proposal unless its key is taken by another status than stale. A stale proposal made no change and its
 * notes moved on, so the new one takes its place under a new id: a client holding the old id never applies content it
 * did not see.
 */
export async function insertDream(dream: NewDream): Promise<string | undefined> {
  const stored = await db()
    .insert(dreamProposals)
    .values({ id: newId("dr"), ...dream })
    .onConflictDoUpdate({
      target: [dreamProposals.workspaceId, dreamProposals.key],
      set: { id: newId("dr"), change: dream.change, reason: dream.reason, basis: dream.basis, status: "pending", applied: null, createdAt: Date.now(), resolvedAt: null },
      setWhere: eq(dreamProposals.status, "stale"),
    })
    .returning({ id: dreamProposals.id });
  return stored[0]?.id;
}

const notStale = ne(dreamProposals.status, "stale");

const PAIR_PREFIX = "pair:";

/** The key of the proposal about two notes, in whichever order they come. */
export const pairKey = (a: string, b: string) => `${PAIR_PREFIX}${[a, b].sort().join(":")}`;

export type PairDream = Pick<DreamProposal, "key" | "id" | "status" | "basis">;

/** Every live proposal about a pair of notes in these workspaces. */
export async function pairDreams(workspaceIds: readonly string[]): Promise<PairDream[]> {
  return db()
    .select({ key: dreamProposals.key, id: dreamProposals.id, status: dreamProposals.status, basis: dreamProposals.basis })
    .from(dreamProposals)
    .where(and(inArray(dreamProposals.workspaceId, [...workspaceIds]), like(dreamProposals.key, `${PAIR_PREFIX}%`), notStale));
}

type RetagChange = Extract<DreamChange, { kind: "retag" }>;
export type RetagDream = Pick<DreamProposal, "id" | "key" | "status" | "resolvedAt" | "revertRequestedAt"> & { change: RetagChange };

export async function retagDreams(workspaceId: string): Promise<RetagDream[]> {
  const rows = await db()
    .select({ id: dreamProposals.id, key: dreamProposals.key, status: dreamProposals.status, resolvedAt: dreamProposals.resolvedAt, revertRequestedAt: dreamProposals.revertRequestedAt, change: dreamProposals.change })
    .from(dreamProposals)
    .where(and(eq(dreamProposals.workspaceId, workspaceId), like(dreamProposals.key, "retag:%"), notStale));
  return rows.flatMap(({ change, ...row }) => (change.kind === "retag" ? [{ ...row, change }] : []));
}

/** Marks a pending proposal stale. Returns whether it did. */
export async function staleIfPending(id: string): Promise<boolean> {
  return (await move(id, "pending", "stale")) !== undefined;
}

/** The status of the live proposal under each key of the workspace, in one query. */
export async function dreamKeys(workspaceId: string): Promise<Map<string, DreamStatus>> {
  const rows = await db()
    .select({ key: dreamProposals.key, status: dreamProposals.status })
    .from(dreamProposals)
    .where(and(eq(dreamProposals.workspaceId, workspaceId), notStale));
  return new Map(rows.map((r) => [r.key, r.status]));
}

/**
 * The key to propose a recurring fix under, or null when its proposal is pending, in progress, dismissed, or reverted. An
 * applied proposal keeps its row for a revert, so the next fix takes a numbered key.
 */
export function recurringKey(known: ReadonlyMap<string, DreamStatus>, key: string): string | null {
  let candidate = key;
  for (let n = 2; known.get(candidate) === "applied"; n++) candidate = `${key}#${n}`;
  return known.has(candidate) ? null : candidate;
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
  /** False once a note or container a revert needs was purged or is gone, so 되돌리기 can no longer work. */
  revertible: boolean;
}

/** The notes and containers a revert reads or writes: every one the change names, and every one apply recorded. */
const revertNeeds = (row: DreamProposal) => [...new Set([...handlerOf(row.change).reads(row.change), ...Object.keys(row.applied ?? {})])];

const statusFilter = (status: DreamStatus | readonly DreamStatus[] | undefined) =>
  status === undefined ? undefined : typeof status === "string" ? eq(dreamProposals.status, status) : inArray(dreamProposals.status, [...status]);

export async function listDreams(
  access: Access,
  filter: { workspace?: string | undefined; status?: DreamStatus | readonly DreamStatus[] | undefined } = {},
): Promise<DreamView[]> {
  const scope = await readScope(access, filter.workspace);
  if (scope.length === 0) return [];
  if (access.canWrite) await settleStuckDreams(scope);
  const rows = await db()
    .select()
    .from(dreamProposals)
    .where(and(inArray(dreamProposals.workspaceId, scope), statusFilter(filter.status)))
    .orderBy(desc(dreamProposals.createdAt))
    .limit(DREAM_LIST_LIMIT);
  const ids = [...new Set(rows.flatMap(revertNeeds))];
  const [titled, named] = ids.length
    ? await Promise.all([
        Promise.all(
          chunks(ids).map((chunk) =>
            db()
              .select({ id: notes.id, title: notes.title, content: notes.content, workspaceId: notes.workspaceId })
              .from(notes)
              .where(inArray(notes.id, chunk)),
          ),
        ).then((parts) => parts.flat()),
        Promise.all(
          chunks(ids).map((chunk) =>
            db()
              .select({ id: containers.id, name: containers.name, workspaceId: containers.workspaceId })
              .from(containers)
              .where(inArray(containers.id, chunk)),
          ),
        ).then((parts) => parts.flat()),
      ])
    : [[], []];
  const present = new Set([...titled, ...named].map((r) => r.id));
  const titles = new Map([
    ...titled.filter((n) => canRead(access, n.workspaceId)).map((n): [string, string] => [n.id, n.title || n.content.slice(0, 60)]),
    ...named.filter((c) => canRead(access, c.workspaceId)).map((c): [string, string] => [c.id, c.name]),
  ]);
  return Promise.all(
    rows.map(async (row) => ({
      ...row,
      titles: Object.fromEntries(handlerOf(row.change).reads(row.change).map((id) => [id, titles.get(id) ?? id])),
      affected: row.change.kind === "retag" ? await countHolders(row.workspaceId, row.change.from) : null,
      revertible: revertNeeds(row).every((id) => present.has(id)),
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

const STALE = "The notes or containers changed since this proposal was made, so it is stale. Nothing was changed.";

/**
 * Moves the row from `from` to `to` only while it is still in `from`, so a second click or a second client does nothing
 * twice. A claim stamps `resolvedAt`, which dates it. A move out of a claim passes that stamp as `claim`, so a worker
 * whose claim was settled and taken again by another changes nothing. A move to applied keeps the stamp: decisionOn
 * orders unifications by when they started, so one the owner asked to revert while a later one was writing stays the
 * latest decision.
 */
async function move(id: string, from: DreamStatus, to: DreamStatus, changes: { applied?: Versions | null } = {}, claim?: number): Promise<DreamProposal | undefined> {
  return db()
    .update(dreamProposals)
    .set({ ...changes, status: to, resolvedAt: to === "pending" ? null : to === "applied" ? undefined : Date.now() })
    .where(and(eq(dreamProposals.id, id), eq(dreamProposals.status, from), claim === undefined ? undefined : eq(dreamProposals.resolvedAt, claim)))
    .returning()
    .get();
}

const hasRecorded = (row: DreamProposal) => Object.keys(row.applied ?? {}).length > 0;

/**
 * Settles a claim older than CLAIM_TIMEOUT_MS: an apply keeps what it recorded (so 되돌리기 can undo it) or goes back to
 * pending, and a revert goes back to applied with the notes it has not undone. Like a move, it keeps the stamp of a row
 * it makes applied. Matches the claim's own timestamp, so a newer claim on the same row is left alone.
 */
async function settle(row: DreamProposal): Promise<DreamProposal> {
  if (!isDreamInProgress(row.status) || row.resolvedAt === null || row.resolvedAt > Date.now() - CLAIM_TIMEOUT_MS) return row;
  const pending = row.status === "applying" && !hasRecorded(row);
  const settled = await db()
    .update(dreamProposals)
    .set({ status: pending ? "pending" : "applied", ...(pending && { applied: null, resolvedAt: null }) })
    .where(and(eq(dreamProposals.id, row.id), eq(dreamProposals.status, row.status), eq(dreamProposals.resolvedAt, row.resolvedAt)))
    .returning()
    .get();
  return settled ?? current(row.id);
}

/** The nightly pass settles every abandoned claim, and a listing settles those in its workspaces, so no row stays in progress past the timeout. */
export async function settleStuckDreams(workspaceIds?: readonly string[]): Promise<void> {
  const stuck = await db()
    .select()
    .from(dreamProposals)
    .where(
      and(
        inArray(dreamProposals.status, [...DREAM_IN_PROGRESS]),
        lt(dreamProposals.resolvedAt, Date.now() - CLAIM_TIMEOUT_MS),
        workspaceIds === undefined ? undefined : inArray(dreamProposals.workspaceId, [...workspaceIds]),
      ),
    );
  for (const row of stuck) await settle(row);
}

/** The version of each note or container among `ids`. A container is never trashed. */
async function versionsOf(ids: readonly string[]): Promise<Map<string, { version: number; trashed: boolean }>> {
  if (ids.length === 0) return new Map();
  const [noteRows, containerRows] = await Promise.all([
    Promise.all(
      chunks(ids).map((chunk) =>
        db().select({ id: notes.id, version: notes.version, deletedAt: notes.deletedAt }).from(notes).where(inArray(notes.id, chunk)),
      ),
    ).then((parts) => parts.flat()),
    Promise.all(
      chunks(ids).map((chunk) =>
        db().select({ id: containers.id, version: containers.version }).from(containers).where(inArray(containers.id, chunk)),
      ),
    ).then((parts) => parts.flat()),
  ]);
  return new Map([
    ...noteRows.map((r): [string, { version: number; trashed: boolean }] => [r.id, { version: r.version, trashed: r.deletedAt !== null }]),
    ...containerRows.map((r): [string, { version: number; trashed: boolean }] => [r.id, { version: r.version, trashed: false }]),
  ]);
}

/** `undone` accepts a note a revert already replaced, which is what an interrupted revert leaves behind. */
async function changedSince(versions: Versions, undone = false): Promise<boolean> {
  const now = await versionsOf(Object.keys(versions));
  const moved = Object.entries(versions).filter(([id, version]) => {
    const note = now.get(id);
    return !note || note.trashed || note.version !== version;
  });
  if (!undone) return moved.length > 0;
  const results = await Promise.all(moved.map(([id, version]) => wasUndone(id, version)));
  return results.some((undid) => !undid);
}

const claimed = (id: string, status: DreamStatus, claim: number) => and(eq(dreamProposals.id, id), eq(dreamProposals.status, status), eq(dreamProposals.resolvedAt, claim));

const wroteTarget = (target: string, writeToken: string) =>
  or(
    exists(
      db()
        .select({ id: notes.id })
        .from(notes)
        .where(and(eq(notes.id, target), eq(notes.writeToken, writeToken))),
    ),
    exists(
      db()
        .select({ id: containers.id })
        .from(containers)
        .where(and(eq(containers.id, target), eq(containers.writeToken, writeToken))),
    ),
  );

const LOST_APPLY = "This proposal is no longer being applied, so it stopped writing.";

/** The note writes of one apply, guarded by its claim; see Claim. */
const claimOf = (id: string, claim: number, initialApplied: Versions): Claim => {
  let applied: Versions = { ...initialApplied };
  return {
    guard: {
      holds: exists(db().select({ id: dreamProposals.id }).from(dreamProposals).where(claimed(id, "applying", claim))),
      record: (target, version, writeToken) =>
        db()
          .update(dreamProposals)
          .set({ applied: { ...applied, [target]: version } })
          .where(and(claimed(id, "applying", claim), wroteTarget(target, writeToken))),
      landed: (target, version) => {
        applied = { ...applied, [target]: version };
      },
    },
    async stopIfLost() {
      const row = await db().select({ id: dreamProposals.id }).from(dreamProposals).where(claimed(id, "applying", claim)).get();
      if (!row) throw conflict(LOST_APPLY);
    },
  };
};

const LOST_REVERT = "This proposal is no longer being reverted, so it stopped undoing.";

/** The id drops out of `applied` under the revert's claim; see Release. */
const releaseOf = (id: string, claim: number, initialApplied: Versions): Release => {
  let applied: Versions = { ...initialApplied };
  const without = (target: string): Versions => {
    const next = { ...applied };
    delete next[target];
    applied = next;
    return next;
  };
  return {
    holds: exists(db().select({ id: dreamProposals.id }).from(dreamProposals).where(claimed(id, "reverting", claim))),
    forgetStatement: (target, writeToken) => {
      const next = without(target);
      return db()
        .update(dreamProposals)
        .set({ applied: next })
        .where(and(claimed(id, "reverting", claim), wroteTarget(target, writeToken)));
    },
    forget: async (target) => {
      const edited = await db()
        .update(dreamProposals)
        .set({ applied: without(target) })
        .where(claimed(id, "reverting", claim))
        .returning({ id: dreamProposals.id });
      if (edited.length === 0) throw conflict(LOST_REVERT);
    },
  };
};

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
  if (action === "apply") return applyDream(access, row);
  await db()
    .update(dreamProposals)
    .set({ revertRequestedAt: Date.now() })
    .where(and(eq(dreamProposals.id, id), eq(dreamProposals.status, "applied")));
  return revertDream(access, row);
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
  const taken = await move(row.id, "pending", "applying", { applied: {} });
  if (!taken) return current(row.id);
  const claim = taken.resolvedAt!;
  const hold = claimOf(row.id, claim, taken.applied ?? {});
  let fits: boolean;
  try {
    fits = await handlerOf(row.change).apply(access, row.workspaceId, row.change, row.basis, hold);
  } catch (error) {
    if (error instanceof DomainError && error.code === "conflict") await hold.stopIfLost();
    const now = await current(row.id);
    if (now.resolvedAt === claim) {
      if (hasRecorded(now)) await move(row.id, "applying", "applied", {}, claim);
      else await move(row.id, "applying", "pending", { applied: null }, claim);
    }
    throw error;
  }
  if (!fits) {
    await move(row.id, "applying", "stale", { applied: null }, claim);
    throw conflict(STALE);
  }
  return (await move(row.id, "applying", "applied", {}, claim)) ?? current(row.id);
}

/**
 * Claims the proposal as reverting, undoes the notes still in `applied`, and drops each from the row as it goes. Done,
 * it is reverted; an error puts it back to applied with the notes not yet undone, so a retry finishes the rest. A note
 * an interrupted revert already undid counts as unchanged, so that retry is not refused.
 */
async function revertDream(access: Access, row: DreamProposal): Promise<DreamProposal> {
  const needed = revertNeeds(row);
  if ((await versionsOf(needed)).size < needed.length) {
    throw conflict("A note this proposal touched was permanently deleted from the trash, or a container it touched is gone, so it can no longer be reverted. Nothing was changed.");
  }
  if (await changedSince(row.applied ?? {}, true)) {
    const kept = row.change.kind === "retag" ? " This tag is not unified again on its own, so you can change it back on each note." : "";
    throw conflict(`A note or container changed after this proposal was applied, so reverting would undo that edit. Nothing was changed.${kept}`);
  }
  const taken = await move(row.id, "applied", "reverting");
  if (!taken) return current(row.id);
  const claim = taken.resolvedAt!;
  try {
    await handlerOf(taken.change).revert(access, taken.change, taken.applied ?? {}, releaseOf(row.id, claim, taken.applied ?? {}));
  } catch (error) {
    await move(row.id, "reverting", "applied", {}, claim);
    throw error;
  }
  return (await move(row.id, "reverting", "reverted", {}, claim)) ?? current(row.id);
}

async function current(id: string): Promise<DreamProposal> {
  const row = await db().select().from(dreamProposals).where(eq(dreamProposals.id, id)).get();
  if (!row) throw notFound(`Proposal ${id}`);
  return row;
}
