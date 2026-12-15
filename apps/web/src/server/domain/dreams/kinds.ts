import { and, count, eq, isNull, notInArray, sql } from "drizzle-orm";
import type { DreamChange, DreamKind, NoteVersions } from "../../../shared/dream.ts";
import { UNTRUSTED_NOTE_SOURCES } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { notes, type Note } from "../../db/schema.ts";
import type { Access } from "../access.ts";
import { DomainError } from "../errors.ts";
import { linkNotes, unlinkNotes } from "../links.ts";
import { undoNote, wasUndone } from "../history.ts";
import { loadNote, normalizeTags, restoreNote, trashNote, writeNote, type WriteGuard } from "../notes.ts";

/** The reason a dream's writes carry in note versions and events. */
export const DREAM = "dream";

/** A retag that would rewrite more notes than this is left to the owner. */
export const MAX_RETAG_NOTES = 100;

type ChangeOf<K extends DreamKind> = Extract<DreamChange, { kind: K }>;

/**
 * The apply's hold on its proposal. Every note write passes `guard`: it lands only while the proposal is still applying
 * under this claim, and records the version it produced in the same batch, so the proposal always says what was
 * changed even if the worker dies, and a worker whose claim was settled writes no further note. The supersedes link
 * passes `guard.holds` too. A guarded write that conflicts calls `stopIfLost`, which throws once the claim is gone.
 */
export interface Claim {
  guard: WriteGuard;
  stopIfLost(): Promise<void>;
}
/** Drops a note from the proposal once its write was undone. Throws once the proposal is no longer being reverted. */
export type Forget = (noteId: string) => Promise<void>;

interface DreamKindHandler<C extends DreamChange> {
  /** The notes the change reads, for the preview and the stale check. Retag reads none: it works on the tags notes hold now. */
  noteIds(change: C): string[];
  /**
   * Makes the change as `access`, passing `claim.guard` to each note write. Notes are written only at the version in
   * `basis`. Returns false when the notes no longer fit the change.
   */
  apply(access: Access, workspaceId: string, change: C, basis: NoteVersions, claim: Claim): Promise<boolean>;
  /** Undoes `apply` note by note, calling `forget` after each. The caller has checked that no note in `applied` changed since; a retry gets only the notes still left. */
  revert(access: Access, change: C, applied: NoteVersions, forget: Forget): Promise<void>;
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

export const holdingTags = (workspaceId: string, tags: readonly string[]) =>
  and(
    eq(notes.workspaceId, workspaceId),
    isNull(notes.deletedAt),
    notInArray(notes.source, [...UNTRUSTED_NOTE_SOURCES]),
    sql`exists (select 1 from json_each(${notes.tags}) where value in (select value from json_each(${JSON.stringify(tags)})))`,
  );

export async function countHolders(workspaceId: string, tags: readonly string[]): Promise<number> {
  const row = await db().select({ n: count() }).from(notes).where(holdingTags(workspaceId, tags)).get();
  return row?.n ?? 0;
}

/** One more than the cap, so a caller can tell the cap was exceeded. */
const notesHoldingTags = (workspaceId: string, tags: readonly string[]): Promise<Note[]> =>
  db()
    .select()
    .from(notes)
    .where(holdingTags(workspaceId, tags))
    .limit(MAX_RETAG_NOTES + 1);

const merge: DreamKindHandler<ChangeOf<"merge">> = {
  noteIds: (c) => [c.keepId, ...c.absorbIds],
  async apply(access, _workspaceId, c, basis, claim) {
    await writeNote(access, await loadNote(access, c.keepId), { title: c.title, content: c.content, tags: c.tags }, DREAM, {
      expectedVersion: basis[c.keepId],
      guard: claim.guard,
    });
    for (const id of c.absorbIds) await trashNote(access, id, { expectedVersion: basis[id], guard: claim.guard });
    for (const id of c.absorbIds) await linkDream(access, c.keepId, id, claim);
    return true;
  },
  async revert(access, c, applied, forget) {
    const version = applied[c.keepId];
    if (version === undefined) return;
    for (const id of c.absorbIds) await restoreNote(access, id);
    for (const id of c.absorbIds) await unlinkNotes(access, c.keepId, id, "supersedes", DREAM);
    await undoWrite(access, c.keepId, version);
    await forget(c.keepId);
  },
};

const supersede: DreamKindHandler<ChangeOf<"supersede">> = {
  noteIds: (c) => [c.newerId, c.olderId],
  async apply(access, _workspaceId, c, basis, claim) {
    await writeNote(access, await loadNote(access, c.olderId), { status: "deprecated" }, DREAM, { expectedVersion: basis[c.olderId], guard: claim.guard });
    await linkDream(access, c.newerId, c.olderId, claim);
    return true;
  },
  async revert(access, c, applied, forget) {
    const version = applied[c.olderId];
    if (version === undefined) return;
    await unlinkNotes(access, c.newerId, c.olderId, "supersedes", DREAM);
    await undoWrite(access, c.olderId, version);
    await forget(c.olderId);
  },
};

const retag: DreamKindHandler<ChangeOf<"retag">> = {
  noteIds: () => [],
  async apply(access, workspaceId, c, _basis, claim) {
    const holders = await notesHoldingTags(workspaceId, c.from);
    if (holders.length === 0 || holders.length > MAX_RETAG_NOTES) return false;
    let wrote = 0;
    for (const note of holders) {
      const tags = normalizeTags(note.tags.map((t) => (c.from.includes(t) ? c.to : t)));
      try {
        await writeNote(access, note, { tags }, DREAM, { guard: claim.guard });
      } catch (error) {
        if (!(error instanceof DomainError && error.code === "conflict")) throw error;
        await claim.stopIfLost();
        continue;
      }
      wrote++;
    }
    return wrote > 0;
  },
  async revert(access, _c, applied, forget) {
    for (const [id, version] of Object.entries(applied)) {
      await undoWrite(access, id, version);
      await forget(id);
    }
  },
};

const HANDLERS: { [K in DreamKind]: DreamKindHandler<ChangeOf<K>> } = { merge, supersede, retag };

/** The one place a change's kind selects behavior. */
export const handlerOf = (change: DreamChange) => HANDLERS[change.kind] as DreamKindHandler<DreamChange>;
