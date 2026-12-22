import { and, eq, gt, isNotNull, lt, or } from "drizzle-orm";
import { db } from "../db/client.ts";
import { dreamPairs, events, noteSources, links, noteVersions, notes, workspaces } from "../db/schema.ts";
import { ownerAccess } from "../domain/access.ts";
import { deleteNoteVectors } from "../domain/vectors.ts";
import { runDreams, type DreamRun } from "../domain/dreams/run.ts";
import { writeWeeklyReview } from "../domain/review.ts";
import { broadcast } from "../push/send.ts";

const DAY = 86_400_000;
const TRASH_RETENTION_DAYS = 30;
const PURGE_BATCH = 100;

export async function purgeTrash(now = Date.now()): Promise<number> {
  const stale = await db()
    .select({ id: notes.id, vectorCount: notes.vectorCount })
    .from(notes)
    .where(and(isNotNull(notes.deletedAt), lt(notes.deletedAt, now - TRASH_RETENTION_DAYS * DAY)))
    .limit(PURGE_BATCH);
  let purged = 0;
  for (const { id, vectorCount } of stale) {
    try {
      await deleteNoteVectors(id, vectorCount);
      await db().batch([
        db().delete(links).where(or(eq(links.sourceId, id), eq(links.targetId, id))),
        db().delete(noteVersions).where(eq(noteVersions.noteId, id)),
        db().delete(events).where(eq(events.noteId, id)),
        db().delete(noteSources).where(eq(noteSources.noteId, id)),
        db().delete(dreamPairs).where(or(eq(dreamPairs.lowId, id), eq(dreamPairs.highId, id))),
        db().delete(notes).where(eq(notes.id, id)),
      ]);
      purged++;
    } catch (error) {
      console.error("purge failed", id, error);
    }
  }
  return purged;
}

/** Looks for fixes overnight. Tag spellings are unified at once and the rest is queued; the owner is told only when either happened. */
export async function runNightlyDreams(): Promise<DreamRun> {
  const run = await runDreams();
  if (run.created > 0 || run.applied > 0) {
    const title = [run.created > 0 ? `정리 제안 ${run.created}건` : "", run.applied > 0 ? `태그 통일 ${run.applied}건` : ""].filter(Boolean).join(" · ");
    const body = [run.created > 0 ? "승인을 기다리는 제안이 있어요." : "", run.applied > 0 ? "갈라진 태그 표기를 통일했어요. 정리 제안에서 되돌릴 수 있어요." : ""].filter(Boolean).join(" ");
    await broadcast({ title, body, url: "/dreams", tag: "dreams" });
  }
  return run;
}

export async function runWeeklyReviews(now = Date.now()): Promise<number> {
  const active = await db().select().from(workspaces).where(eq(workspaces.status, "active"));
  let written = 0;
  for (const ws of active) {
    try {
      const recent = await db()
        .select({ id: notes.id })
        .from(notes)
        .where(and(eq(notes.workspaceId, ws.id), eq(notes.kind, "review"), gt(notes.createdAt, now - 6 * DAY)))
        .limit(1)
        .get();
      if (recent) continue;
      const review = await writeWeeklyReview(ownerAccess("system", "weekly-review"), ws.id);
      if (!review) continue;
      written++;
      await broadcast({ title: `주간 리뷰: ${ws.name}`, body: "이번 주 리뷰가 준비됐어요.", url: `/notes/${review.id}`, tag: `review-${ws.id}` });
    } catch (error) {
      console.error("weekly review failed", ws.id, error);
    }
  }
  return written;
}

