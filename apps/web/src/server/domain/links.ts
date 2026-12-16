import { and, eq, or, type SQL } from "drizzle-orm";
import { db } from "../db/client.ts";
import { events, links, notes, type LinkType } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { noteRefIds } from "../../shared/mention-links.ts";
import { invalid } from "./errors.ts";
import { eventValues, loadNote } from "./notes.ts";

interface LinkOptions {
  /** Leave a link already there as it is instead of replacing it. */
  keepExisting?: boolean;
  /** The link is written only while this holds, so a caller can tie it to a row of its own, as `WriteGuard.holds` does for a note write. */
  guard?: SQL;
}

/** Writes the link, replacing one already there unless `keepExisting`. */
export async function linkNotes(access: Access, sourceId: string, targetId: string, type: LinkType, note = "", { keepExisting = false, guard }: LinkOptions = {}): Promise<void> {
  assertCanWrite(access);
  if (sourceId === targetId) throw invalid("A note cannot link to itself");
  const [a, b] = await Promise.all([loadNote(access, sourceId), loadNote(access, targetId)]);
  if (guard) {
    const held = await db().select({ id: notes.id }).from(notes).where(and(eq(notes.id, sourceId), guard)).get();
    if (!held) return;
  }
  const target = [links.sourceId, links.targetId, links.type];
  const existing = keepExisting
    ? await db()
        .select({ sourceId: links.sourceId })
        .from(links)
        .where(and(eq(links.sourceId, a.id), eq(links.targetId, b.id), eq(links.type, type)))
        .get()
    : undefined;
  const insert = db().insert(links).values({ sourceId: a.id, targetId: b.id, type, provenance: "explicit", weight: 1, note, createdAt: Date.now() });
  const write = keepExisting
    ? insert.onConflictDoNothing({ target })
    : insert.onConflictDoUpdate({ target, set: { provenance: "explicit", weight: 1, note } });
  const statements = existing
    ? [write]
    : [write, db().insert(events).values(eventValues(access, a, "linked", { targetId: b.id, type }))];
  await db().batch(statements as [(typeof statements)[number], ...typeof statements]);
}

/**
 * A `[title](/notes/<id>)` link in a body the dashboard wrote becomes a `relates_to` link from this note, once the
 * note itself is saved. The MCP tools do not call this, and taking a link out of a body never unlinks. It is
 * best-effort: a target in the trash is skipped, a failure is logged, and nothing rejects, since the body is already
 * written. `alreadyMentioned` are the ids the body held before this save.
 */
export async function linkMentionedNotes(access: Access, sourceId: string, content: string, alreadyMentioned: readonly string[] = []): Promise<void> {
  const targets = noteRefIds(content).filter((id) => id !== sourceId && !alreadyMentioned.includes(id));
  const results = await Promise.allSettled(
    targets.map(async (targetId) => {
      if ((await loadNote(access, targetId)).deletedAt !== null) return;
      await linkNotes(access, sourceId, targetId, "relates_to", "", { keepExisting: true });
    }),
  );
  results.forEach((result, index) => {
    if (result.status === "rejected") console.error("mention link failed", sourceId, targets[index], result.reason);
  });
}

/** Removes the links between two notes in either direction. With `note`, only those links that carry it, so a dream can leave the owner's own link alone. */
export async function unlinkNotes(access: Access, sourceId: string, targetId: string, type?: LinkType, note?: string): Promise<number> {
  assertCanWrite(access);
  await Promise.all([loadNote(access, sourceId), loadNote(access, targetId)]);
  const pair = or(
    and(eq(links.sourceId, sourceId), eq(links.targetId, targetId)),
    and(eq(links.sourceId, targetId), eq(links.targetId, sourceId)),
  );
  const removed = await db()
    .delete(links)
    .where(and(pair, type ? eq(links.type, type) : undefined, note === undefined ? undefined : eq(links.note, note)))
    .returning();
  return removed.length;
}
