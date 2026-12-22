import { and, eq, sql } from "drizzle-orm";
import type { Versions } from "../../../shared/dream.ts";
import { db } from "../../db/client.ts";
import { dreamPairs, dreamProposals } from "../../db/schema.ts";

/**
 * Moves waiting proposals and pair judgments on to the versions a tag rewrite `wrote`, so a changed spelling neither
 * makes a proposal stale nor has a pair judged again. Each write raised its note by one version, so a row that read an
 * older one, from before an edit, stays behind and still goes stale.
 */
export async function rebaseOnTags(wrote: Versions): Promise<void> {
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

/** Rewrites the tags waiting merges would write, so applying one does not bring an old spelling back. */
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
