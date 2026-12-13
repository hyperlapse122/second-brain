import { and, eq, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { links, type LinkType } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { invalid } from "./errors.ts";
import { eventStatement, loadNote } from "./notes.ts";

export async function linkNotes(access: Access, sourceId: string, targetId: string, type: LinkType, note = ""): Promise<void> {
  assertCanWrite(access);
  if (sourceId === targetId) throw invalid("A note cannot link to itself");
  const [a, b] = await Promise.all([loadNote(access, sourceId), loadNote(access, targetId)]);
  await db().batch([
    db()
      .insert(links)
      .values({ sourceId: a.id, targetId: b.id, type, provenance: "explicit", weight: 1, note })
      .onConflictDoUpdate({ target: [links.sourceId, links.targetId, links.type], set: { provenance: "explicit", weight: 1, note } }),
    eventStatement(access, a, "linked", { targetId: b.id, type }),
  ]);
}

export async function unlinkNotes(access: Access, sourceId: string, targetId: string, type?: LinkType): Promise<number> {
  assertCanWrite(access);
  await Promise.all([loadNote(access, sourceId), loadNote(access, targetId)]);
  const pair = sql`((${links.sourceId} = ${sourceId} AND ${links.targetId} = ${targetId}) OR (${links.sourceId} = ${targetId} AND ${links.targetId} = ${sourceId}))`;
  const removed = await db()
    .delete(links)
    .where(type ? and(pair, eq(links.type, type)) : pair)
    .returning();
  return removed.length;
}
