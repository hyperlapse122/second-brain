import { and, eq, sql, type SQL } from "drizzle-orm";
import { db } from "../db/client.ts";
import { links, type LinkType } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { noteRefIds } from "../../shared/mention-links.ts";
import { invalid } from "./errors.ts";
import { eventStatement, loadNote } from "./notes.ts";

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
  const insert = db()
    .insert(links)
    .select(sql`SELECT ${a.id}, ${b.id}, ${type}, 'explicit', 1, ${note}, ${Date.now()} WHERE ${guard ?? sql`1`}`);
  const target = [links.sourceId, links.targetId, links.type];
  await db().batch([
    keepExisting ? insert.onConflictDoNothing({ target }) : insert.onConflictDoUpdate({ target, set: { provenance: "explicit", weight: 1, note } }),
    eventStatement(access, a, "linked", { targetId: b.id, type }),
  ]);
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
  const pair = sql`((${links.sourceId} = ${sourceId} AND ${links.targetId} = ${targetId}) OR (${links.sourceId} = ${targetId} AND ${links.targetId} = ${sourceId}))`;
  const removed = await db()
    .delete(links)
    .where(and(pair, type ? eq(links.type, type) : undefined, note === undefined ? undefined : eq(links.note, note)))
    .returning();
  return removed.length;
}
