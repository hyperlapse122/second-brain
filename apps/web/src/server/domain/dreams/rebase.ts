import { and, eq, sql } from "drizzle-orm";
import type { Versions } from "../../../shared/dream.ts";
import { db } from "../../db/client.ts";
import { dreamPairs, dreamProposals, notes } from "../../db/schema.ts";

export async function rebaseOnTags(wrote: Versions): Promise<void> {
  if (Object.keys(wrote).length === 0) return;
  const versions = JSON.stringify(wrote);
  const basis = dreamProposals.basis;
  await db().batch([
    db()
      .update(dreamProposals)
      .set({
        basis: sql`(SELECT json_group_object(b.key, CASE WHEN b.value = w.value - 1 THEN w.value ELSE b.value END) FROM json_each(${basis}) b LEFT JOIN json_each(${versions}) w ON w.key = b.key)`,
      })
      .where(
        and(
          eq(dreamProposals.status, "pending"),
          sql`EXISTS (SELECT 1 FROM json_each(${basis}) b JOIN json_each(${versions}) w ON w.key = b.key WHERE b.value = w.value - 1)`,
        ),
      ),
    db()
      .update(dreamPairs)
      .set({ lowVersion: sql`${dreamPairs.lowVersion} + 1` })
      .where(sql`EXISTS (SELECT 1 FROM json_each(${versions}) w WHERE w.key = ${dreamPairs.lowId} AND w.value - 1 = ${dreamPairs.lowVersion})`),
    db()
      .update(dreamPairs)
      .set({ highVersion: sql`${dreamPairs.highVersion} + 1` })
      .where(sql`EXISTS (SELECT 1 FROM json_each(${versions}) w WHERE w.key = ${dreamPairs.highId} AND w.value - 1 = ${dreamPairs.highVersion})`),
  ]);
}

export async function retagWaitingMerges(workspaceId: string, from: readonly string[], to: string): Promise<void> {
  const change = dreamProposals.change;
  const old = sql`t.value IN (SELECT value FROM json_each(${JSON.stringify(from)}))`;
  await db()
    .update(dreamProposals)
    .set({
      change: sql`json_set(${change}, '$.tags', json((SELECT json_group_array(DISTINCT CASE WHEN ${old} THEN ${to} ELSE t.value END) FROM json_each(${change}, '$.tags') t)))`,
    })
    .where(
      and(
        eq(dreamProposals.workspaceId, workspaceId),
        eq(dreamProposals.status, "pending"),
        sql`json_extract(${change}, '$.kind') = 'merge'`,
        sql`EXISTS (SELECT 1 FROM json_each(${change}, '$.tags') t WHERE ${old})`,
      ),
    );
}

/**
 * The way back from a unification: a waiting merge of an undone note takes, in place of `to`, the spellings its notes
 * hold now. Read from the notes, so it also covers a merge proposed after the unification and may run again.
 */
export async function respellWaitingMerges(undone: Versions, from: readonly string[], to: string): Promise<void> {
  const ids = Object.keys(undone);
  if (ids.length === 0) return;
  const { change, basis } = dreamProposals;
  const held = sql`SELECT tag.value FROM json_each(${basis}) b JOIN ${notes} n ON n.id = b.key JOIN json_each(n.tags) tag WHERE tag.value IN (SELECT value FROM json_each(${JSON.stringify([...from, to])}))`;
  await db()
    .update(dreamProposals)
    .set({
      change: sql`json_set(${change}, '$.tags', json((SELECT json_group_array(DISTINCT coalesce(held.value, t.value)) FROM json_each(${change}, '$.tags') t LEFT JOIN (${held}) held ON t.value = ${to})))`,
    })
    .where(
      and(
        eq(dreamProposals.status, "pending"),
        sql`json_extract(${change}, '$.kind') = 'merge'`,
        sql`EXISTS (SELECT 1 FROM json_each(${change}, '$.tags') t WHERE t.value = ${to})`,
        sql`EXISTS (SELECT 1 FROM json_each(${basis}) b WHERE b.key IN (SELECT value FROM json_each(${JSON.stringify(ids)})))`,
      ),
    );
}
