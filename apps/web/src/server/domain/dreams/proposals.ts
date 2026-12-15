import { count, desc, eq, inArray, and, sql } from "drizzle-orm";
import type { DreamChange, NoteVersions } from "../../../shared/dream.ts";
import type { DreamStatus } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { dreamProposals, notes, type DreamProposal } from "../../db/schema.ts";
import { newId } from "../../lib/ids.ts";
import { assertCanRead, assertCanWrite, readScope, type Access } from "../access.ts";
import { conflict, notFound } from "../errors.ts";
import { countHolders, handlerOf } from "./kinds.ts";

const LIST_LIMIT = 50;

export interface NewDream {
  workspaceId: string;
  key: string;
  change: DreamChange;
  reason: string;
  basis: NoteVersions;
}

/** Stores the proposal unless its key is taken, by a pending, applied, or dismissed one. Returns whether it was new. */
export async function insertDream(dream: NewDream): Promise<boolean> {
  const inserted = await db()
    .insert(dreamProposals)
    .values({ id: newId("dr"), ...dream })
    .onConflictDoNothing({ target: [dreamProposals.workspaceId, dreamProposals.key] })
    .returning({ id: dreamProposals.id });
  return inserted.length > 0;
}

export async function dreamExists(workspaceId: string, key: string): Promise<boolean> {
  const row = await db()
    .select({ id: dreamProposals.id })
    .from(dreamProposals)
    .where(and(eq(dreamProposals.workspaceId, workspaceId), eq(dreamProposals.key, key)))
    .get();
  return row !== undefined;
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
        .select({ id: notes.id, title: notes.title, content: notes.content })
        .from(notes)
        .where(sql`${notes.id} in (select value from json_each(${JSON.stringify(ids)}))`)
    : [];
  const titles = new Map(titled.map((n) => [n.id, n.title || n.content.slice(0, 60)]));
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
async function move(id: string, from: DreamStatus, to: DreamStatus): Promise<DreamProposal | undefined> {
  return db()
    .update(dreamProposals)
    .set({ status: to, resolvedAt: to === "pending" ? null : Date.now() })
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

export async function resolveDream(access: Access, id: string, action: DreamAction): Promise<DreamProposal> {
  assertCanWrite(access);
  const row = await db().select().from(dreamProposals).where(eq(dreamProposals.id, id)).get();
  if (!row) throw notFound(`Proposal ${id}`);
  assertCanRead(access, row.workspaceId);
  const { from, to } = MOVES[action];
  if (row.status === to) return row;
  if (row.status !== from) throw conflict(`This proposal is ${row.status}, so it cannot be ${to}`);

  if (action === "dismiss") return (await move(id, from, to)) ?? (await current(id));
  if (action === "apply" && (await changedSince(row.basis))) {
    await move(id, from, "stale");
    throw conflict(STALE);
  }
  if (action === "revert" && (await changedSince(row.applied ?? {}))) {
    throw conflict("A note changed after this proposal was applied, so reverting would undo that edit. Nothing was changed.");
  }

  const claimed = await move(id, from, to);
  if (!claimed) return current(id);
  const handler = handlerOf(row.change);
  let applied: NoteVersions | null = null;
  try {
    if (action === "revert") await handler.revert(access, row.change, row.applied ?? {});
    else applied = await handler.apply(access, row.workspaceId, row.change);
  } catch (error) {
    await move(id, to, from);
    throw error;
  }
  if (action === "revert") return claimed;
  if (!applied) {
    await move(id, to, "stale");
    throw conflict(STALE);
  }
  return (await db().update(dreamProposals).set({ applied }).where(eq(dreamProposals.id, id)).returning().get()) ?? claimed;
}

async function current(id: string): Promise<DreamProposal> {
  const row = await db().select().from(dreamProposals).where(eq(dreamProposals.id, id)).get();
  if (!row) throw notFound(`Proposal ${id}`);
  return row;
}
