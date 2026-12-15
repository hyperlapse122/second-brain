import { and, count, eq, isNull, sql } from "drizzle-orm";
import type { DreamChange, DreamKind, NoteVersions } from "../../../shared/dream.ts";
import { db } from "../../db/client.ts";
import { notes, type Note } from "../../db/schema.ts";
import type { Access } from "../access.ts";
import { DomainError } from "../errors.ts";
import { linkNotes, unlinkNotes } from "../links.ts";
import { undoNote } from "../history.ts";
import { loadNote, normalizeTags, restoreNote, trashNote, writeNote } from "../notes.ts";

/** The reason a dream's writes carry in note versions and events. */
export const DREAM = "dream";

/** A retag that would rewrite more notes than this is left to the owner. */
export const MAX_RETAG_NOTES = 100;

type ChangeOf<K extends DreamKind> = Extract<DreamChange, { kind: K }>;

interface DreamKindHandler<C extends DreamChange> {
  /** The notes the change reads, for the preview and the stale check. Retag reads none: it works on the tags notes hold now. */
  noteIds(change: C): string[];
  /** Makes the change as `access`. Returns the version of each note it wrote, or null when the notes no longer fit the change. */
  apply(access: Access, workspaceId: string, change: C): Promise<NoteVersions | null>;
  /** Undoes `apply`. The caller has checked that no note in `applied` changed since. */
  revert(access: Access, change: C, applied: NoteVersions): Promise<void>;
}

export const holdingTags = (workspaceId: string, tags: readonly string[]) =>
  and(
    eq(notes.workspaceId, workspaceId),
    isNull(notes.deletedAt),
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
  async apply(access, _workspaceId, c) {
    const keep = await writeNote(access, await loadNote(access, c.keepId), { title: c.title, content: c.content, tags: c.tags }, DREAM);
    for (const id of c.absorbIds) await trashNote(access, id);
    for (const id of c.absorbIds) await linkNotes(access, c.keepId, id, "supersedes", DREAM);
    return { [c.keepId]: keep.version };
  },
  async revert(access, c) {
    for (const id of c.absorbIds) await restoreNote(access, id);
    for (const id of c.absorbIds) await unlinkNotes(access, c.keepId, id, "supersedes");
    await undoNote(access, c.keepId);
  },
};

const supersede: DreamKindHandler<ChangeOf<"supersede">> = {
  noteIds: (c) => [c.newerId, c.olderId],
  async apply(access, _workspaceId, c) {
    const older = await writeNote(access, await loadNote(access, c.olderId), { status: "deprecated" }, DREAM);
    await linkNotes(access, c.newerId, c.olderId, "supersedes", DREAM);
    return { [c.olderId]: older.version };
  },
  async revert(access, c) {
    await unlinkNotes(access, c.newerId, c.olderId, "supersedes");
    await undoNote(access, c.olderId);
  },
};

const retag: DreamKindHandler<ChangeOf<"retag">> = {
  noteIds: () => [],
  async apply(access, workspaceId, c) {
    const holders = await notesHoldingTags(workspaceId, c.from);
    if (holders.length === 0 || holders.length > MAX_RETAG_NOTES) return null;
    const applied: NoteVersions = {};
    for (const note of holders) {
      const tags = normalizeTags(note.tags.map((t) => (c.from.includes(t) ? c.to : t)));
      try {
        applied[note.id] = (await writeNote(access, note, { tags }, DREAM)).version;
      } catch (error) {
        if (!(error instanceof DomainError && error.code === "conflict")) throw error;
      }
    }
    return Object.keys(applied).length > 0 ? applied : null;
  },
  async revert(access, _c, applied) {
    for (const id of Object.keys(applied)) await undoNote(access, id);
  },
};

const HANDLERS: { [K in DreamKind]: DreamKindHandler<ChangeOf<K>> } = { merge, supersede, retag };

/** The one place a change's kind selects behavior. */
export const handlerOf = (change: DreamChange) => HANDLERS[change.kind] as DreamKindHandler<DreamChange>;
