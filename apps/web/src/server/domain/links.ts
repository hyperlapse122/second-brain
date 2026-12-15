import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { links, type LinkType } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { invalid } from "./errors.ts";
import { eventStatement, loadNote } from "./notes.ts";

/** Writes the link, replacing one already there; with `keepExisting`, a link already there is left as it is. */
export async function linkNotes(access: Access, sourceId: string, targetId: string, type: LinkType, note = "", keepExisting = false): Promise<void> {
  assertCanWrite(access);
  if (sourceId === targetId) throw invalid("A note cannot link to itself");
  const [a, b] = await Promise.all([loadNote(access, sourceId), loadNote(access, targetId)]);
  const insert = db().insert(links).values({ sourceId: a.id, targetId: b.id, type, provenance: "explicit", weight: 1, note });
  const target = [links.sourceId, links.targetId, links.type];
  await db().batch([
    keepExisting ? insert.onConflictDoNothing({ target }) : insert.onConflictDoUpdate({ target, set: { provenance: "explicit", weight: 1, note } }),
    eventStatement(access, a, "linked", { targetId: b.id, type }),
  ]);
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
