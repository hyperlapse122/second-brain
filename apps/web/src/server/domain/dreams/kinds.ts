import { and, eq, inArray, isNull, notInArray, type SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import type { DreamChange, DreamKind, Versions } from "../../../shared/dream.ts";
import { UNTRUSTED_NOTE_SOURCES } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { containers, notes, type Note } from "../../db/schema.ts";
import { newId } from "../../lib/ids.ts";
import type { Access } from "../access.ts";
import { conflict, DomainError } from "../errors.ts";
import { carryExplicitLinks, dropCarriedLinks, linkNotes, unlinkNotes } from "../links.ts";
import { undoNote, wasUndone } from "../history.ts";
import { loadNote, normalizeTags, restoreNote, trashNote, writeNote, type WriteGuard } from "../notes.ts";
import { rebaseOnTags, respellWaitingMerges, retagWaitingMerges } from "./rebase.ts";

/** The reason a dream's writes carry in note versions and events. */
export const DREAM = "dream";

/** A retag that would rewrite more notes than this is left to the owner. */
export const MAX_RETAG_NOTES = 100;

type ChangeOf<K extends DreamKind> = Extract<DreamChange, { kind: K }>;

/**
 * The apply's hold on its proposal. Every note write passes `guard`: it lands only while the proposal is still applying
 * under this claim, and records the version it produced in the same batch, so the proposal always says what was
 * changed even if the worker dies, and a worker whose claim was settled writes no further note. A guarded write
 * that conflicts calls `stopIfLost`, which throws once the claim is gone.
 */
export interface Claim {
  guard: WriteGuard;
  stopIfLost(): Promise<void>;
}
/**
 * The revert's hold on its proposal, the counterpart of Claim. `forget` drops an id from `applied` once its change was
 * undone, and throws once the proposal is no longer being reverted. A change that is one statement undoes and forgets
 * in one batch instead: `holds` guards the undo, and `forgetStatement` follows it, matching only when the undo wrote.
 */
export interface Release {
  holds: SQL;
  forgetStatement(id: string, writeToken: string): BatchItem<"sqlite">;
  forget(id: string): Promise<void>;
}

interface DreamKindHandler<C extends DreamChange> {
  /** The notes and containers the change reads, for the preview and the stale check. Retag reads none: it works on the tags notes hold now. */
  reads(change: C): string[];
  /**
   * Makes the change as `access`, passing `claim.guard` to each note write. Notes are written only at the version in
   * `basis`. Returns false when the notes no longer fit the change.
   */
  apply(access: Access, workspaceId: string, change: C, basis: Versions, claim: Claim): Promise<boolean>;
  /** Undoes `apply` one id at a time, forgetting each through `release`. The caller has checked that nothing in `applied` changed since; a retry gets only what is still left. */
  revert(access: Access, change: C, applied: Versions, release: Release): Promise<void>;
}

/** Undoes the note's write at `version`, unless an earlier revert that died before it was forgotten already did. */
async function undoWrite(access: Access, id: string, version: number): Promise<void> {
  if (!(await wasUndone(id, version))) await undoNote(access, id, version);
}

/** Adds the dream's supersedes link only while the claim holds, then stops if it is gone, so a settled apply adds no link after its revert. */
async function linkDream(access: Access, newerId: string, olderId: string, claim: Claim): Promise<void> {
  await linkNotes(access, newerId, olderId, "supersedes", DREAM, { keepExisting: true, guard: claim.guard.holds });
  await claim.stopIfLost();
}

const retaggable = (workspaceId: string) =>
  and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt), notInArray(notes.source, [...UNTRUSTED_NOTE_SOURCES]));

const holdsAnyTag = (tags: readonly string[], wanted: readonly string[]) => tags.some((tag) => wanted.includes(tag));

export async function countHolders(workspaceId: string, tags: readonly string[]): Promise<number> {
  const rows = await db().select({ tags: notes.tags }).from(notes).where(retaggable(workspaceId));
  return rows.filter((row) => holdsAnyTag(row.tags, tags)).length;
}

/** One more than the cap, so a caller can tell the cap was exceeded. */
const notesHoldingTags = async (workspaceId: string, tags: readonly string[]): Promise<Note[]> => {
  const rows = await db().select().from(notes).where(retaggable(workspaceId));
  return rows.filter((row) => holdsAnyTag(row.tags, tags)).slice(0, MAX_RETAG_NOTES + 1);
};

async function firstActive(containerIds: readonly string[]): Promise<string | null> {
  if (containerIds.length === 0) return null;
  const row = await db()
    .select({ id: containers.id })
    .from(containers)
    .where(and(inArray(containers.id, [...containerIds]), eq(containers.status, "active")))
    .get();
  return row?.id ?? null;
}

const merge: DreamKindHandler<ChangeOf<"merge">> = {
  reads: (c) => [c.keepId, ...c.absorbIds],
  async apply(access, _workspaceId, c, basis, claim) {
    const keep = await loadNote(access, c.keepId);
    const absorbed = await Promise.all(c.absorbIds.map((id) => loadNote(access, id)));
    const containerId = keep.containerId ?? (await firstActive(absorbed.flatMap((n) => n.containerId ?? [])));
    const pinned = keep.pinned || absorbed.some((n) => n.pinned);
    await writeNote(access, keep, { title: c.title, content: c.content, tags: c.tags, containerId, pinned }, DREAM, {
      expectedVersion: basis[c.keepId],
      guard: claim.guard,
    });
    for (const id of c.absorbIds) await carryExplicitLinks(id, c.keepId, claim.guard.holds);
    await claim.stopIfLost();
    for (const id of c.absorbIds) await trashNote(access, id, { expectedVersion: basis[id], guard: claim.guard });
    for (const id of c.absorbIds) await linkDream(access, c.keepId, id, claim);
    return true;
  },
  async revert(access, c, applied, { forget }) {
    const version = applied[c.keepId];
    if (version === undefined) return;
    for (const id of c.absorbIds) await restoreNote(access, id);
    for (const id of c.absorbIds) await unlinkNotes(access, c.keepId, id, "supersedes", DREAM);
    for (const id of c.absorbIds) await dropCarriedLinks(id, c.keepId);
    await undoWrite(access, c.keepId, version);
    await forget(c.keepId);
  },
};

const supersede: DreamKindHandler<ChangeOf<"supersede">> = {
  reads: (c) => [c.newerId, c.olderId],
  async apply(access, _workspaceId, c, basis, claim) {
    await writeNote(access, await loadNote(access, c.olderId), { status: "deprecated" }, DREAM, { expectedVersion: basis[c.olderId], guard: claim.guard });
    await linkDream(access, c.newerId, c.olderId, claim);
    return true;
  },
  async revert(access, c, applied, { forget }) {
    const version = applied[c.olderId];
    if (version === undefined) return;
    await unlinkNotes(access, c.newerId, c.olderId, "supersedes", DREAM);
    await undoWrite(access, c.olderId, version);
    await forget(c.olderId);
  },
};

const retag: DreamKindHandler<ChangeOf<"retag">> = {
  reads: () => [],
  async apply(access, workspaceId, c, _basis, claim) {
    const holders = await notesHoldingTags(workspaceId, c.from);
    if (holders.length === 0 || holders.length > MAX_RETAG_NOTES) return false;
    const wrote: Versions = {};
    try {
      for (const note of holders) {
        const tags = normalizeTags(note.tags.map((t) => (c.from.includes(t) ? c.to : t)));
        try {
          wrote[note.id] = (await writeNote(access, note, { tags }, DREAM, { guard: claim.guard })).version;
        } catch (error) {
          if (!(error instanceof DomainError && error.code === "conflict")) throw error;
          await claim.stopIfLost();
        }
      }
    } finally {
      await rebaseOnTags(wrote);
    }
    if (Object.keys(wrote).length === 0) return false;
    await retagWaitingMerges(workspaceId, c.from, c.to);
    return true;
  },
  async revert(access, c, applied, { forget }) {
    const undone: Versions = {};
    try {
      for (const [id, version] of Object.entries(applied)) {
        await undoWrite(access, id, version);
        undone[id] = version + 1;
        await forget(id);
      }
    } finally {
      await rebaseOnTags(undone);
      await respellWaitingMerges(undone, c.from, c.to);
    }
  },
};

const archive: DreamKindHandler<ChangeOf<"archive">> = {
  reads: (c) => [c.containerId],
  async apply(_access, _workspaceId, c, basis, claim) {
    const version = basis[c.containerId]!;
    const writeToken = newId("w");
    const [archived] = await db().batch([
      db()
        .update(containers)
        .set({ status: "archived", version: version + 1, writeToken, updatedAt: Date.now() })
        .where(and(eq(containers.id, c.containerId), eq(containers.version, version), eq(containers.status, "active"), claim.guard.holds))
        .returning({ id: containers.id }),
      claim.guard.record!(c.containerId, version + 1, writeToken),
    ]);
    if (archived.length > 0) {
      claim.guard.landed?.(c.containerId, version + 1);
      return true;
    }
    await claim.stopIfLost();
    return false;
  },
  async revert(_access, c, applied, release) {
    const version = applied[c.containerId];
    if (version === undefined) return;
    const writeToken = newId("w");
    const [restored] = await db().batch([
      db()
        .update(containers)
        .set({ status: "active", version: version + 1, writeToken, updatedAt: Date.now() })
        .where(and(eq(containers.id, c.containerId), eq(containers.version, version), eq(containers.status, "archived"), release.holds))
        .returning({ id: containers.id }),
      release.forgetStatement(c.containerId, writeToken),
    ]);
    if (restored.length === 0) throw conflict("The container changed, or this proposal is no longer being reverted, so it stopped.");
  },
};

const move: DreamKindHandler<ChangeOf<"move">> = {
  reads: (c) => [c.noteId, c.containerId],
  async apply(access, _workspaceId, c, basis, claim) {
    await writeNote(access, await loadNote(access, c.noteId), { containerId: c.containerId }, DREAM, {
      expectedVersion: basis[c.noteId],
      guard: claim.guard,
    });
    return true;
  },
  async revert(access, c, applied, { forget }) {
    const version = applied[c.noteId];
    if (version === undefined) return;
    await undoWrite(access, c.noteId, version);
    await forget(c.noteId);
  },
};

const HANDLERS: { [K in DreamKind]: DreamKindHandler<ChangeOf<K>> } = { merge, supersede, retag, archive, move };

/** The one place a change's kind selects behavior. */
export const handlerOf = (change: DreamChange) => HANDLERS[change.kind] as DreamKindHandler<DreamChange>;
