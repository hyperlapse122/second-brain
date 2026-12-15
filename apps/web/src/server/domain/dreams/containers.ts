import { and, eq, isNull, lte, max, notExists, sql } from "drizzle-orm";
import { db } from "../../db/client.ts";
import { queriesLeft } from "../../db/query-budget.ts";
import { containers, dreamProposals, inboxNote, notes } from "../../db/schema.ts";
import { dreamKeys, insertDream, QUERY_RESERVE } from "./proposals.ts";

const DAY = 86_400_000;
/** A project whose deadline passed this long ago is proposed for archiving. */
const OVERDUE_DAYS = 7;
/** A project with no activity for this long is proposed for archiving. */
const QUIET_DAYS = 30;
/** An inbox note waits this long for the owner to accept the classifier's suggestion before the dream proposes it. */
const INBOX_DAYS = 14;
/** Move proposals stored per workspace per night. */
const MAX_MOVES = 20;

/** Proposes archiving each active project whose deadline passed more than OVERDUE_DAYS ago or that has been quiet for QUIET_DAYS. Returns how many proposals it stored. */
async function runArchives(workspaceId: string, now: number): Promise<number> {
  const projects = await db()
    .select({
      id: containers.id,
      version: containers.version,
      deadlineAt: containers.deadlineAt,
      editedAt: sql<number>`max(${containers.updatedAt}, ${containers.createdAt})`,
      lastNoteAt: max(notes.updatedAt),
    })
    .from(containers)
    .leftJoin(notes, and(eq(notes.containerId, containers.id), isNull(notes.deletedAt)))
    .where(and(eq(containers.workspaceId, workspaceId), eq(containers.kind, "project"), eq(containers.status, "active")))
    .groupBy(containers.id);
  if (projects.length === 0) return 0;
  const known = await dreamKeys(workspaceId);
  let created = 0;
  for (const project of projects) {
    if (queriesLeft() < QUERY_RESERVE) break;
    const key = `archive:${project.id}`;
    if (known.has(key)) continue;
    const overdueDays = project.deadlineAt === null ? 0 : Math.floor((now - project.deadlineAt) / DAY);
    const quietDays = Math.floor((now - Math.max(project.lastNoteAt ?? 0, project.editedAt)) / DAY);
    const reason =
      overdueDays > OVERDUE_DAYS
        ? `마감일이 ${overdueDays}일 지났어요. 보관하자고 제안해요.`
        : quietDays >= QUIET_DAYS
          ? `${quietDays}일째 움직임이 없어요. 보관하자고 제안해요.`
          : null;
    if (!reason) continue;
    const stored = await insertDream({ workspaceId, key, change: { kind: "archive", containerId: project.id }, reason, basis: { [project.id]: project.version } });
    if (stored) created++;
  }
  return created;
}

/** Proposes filing an inbox note into the existing container the classifier suggested, once it has waited INBOX_DAYS. At most MAX_MOVES a night, oldest first. Returns how many proposals it stored. */
async function runMoves(workspaceId: string, now: number): Promise<number> {
  const target = sql<string>`json_extract(${notes.suggestion}, '$.containerId')`;
  const waiting = await db()
    .select({ id: notes.id, version: notes.version, createdAt: notes.createdAt, containerId: containers.id, containerName: containers.name, containerVersion: containers.version })
    .from(notes)
    .innerJoin(containers, and(eq(containers.id, target), eq(containers.workspaceId, notes.workspaceId), eq(containers.status, "active")))
    .where(
      and(
        eq(notes.workspaceId, workspaceId),
        isNull(notes.deletedAt),
        inboxNote,
        lte(notes.createdAt, now - INBOX_DAYS * DAY),
        sql`json_extract(${notes.suggestion}, '$.type') = 'existing'`,
        notExists(
          db()
            .select({ one: sql`1` })
            .from(dreamProposals)
            .where(
              and(
                eq(dreamProposals.workspaceId, workspaceId),
                sql`${dreamProposals.key} = 'move:' || ${notes.id} || ':' || ${containers.id}`,
                sql`${dreamProposals.status} <> 'stale'`,
              ),
            ),
        ),
      ),
    )
    .orderBy(notes.createdAt, notes.id)
    .limit(MAX_MOVES);
  let created = 0;
  for (const note of waiting) {
    if (queriesLeft() < QUERY_RESERVE) break;
    const stored = await insertDream({
      workspaceId,
      key: `move:${note.id}:${note.containerId}`,
      change: { kind: "move", noteId: note.id, containerId: note.containerId },
      reason: `분류 제안대로 「${note.containerName}」 컨테이너로 옮기자고 제안해요. 인박스에서 오래 기다렸어요.`,
      basis: { [note.id]: note.version, [note.containerId]: note.containerVersion },
    });
    if (stored) created++;
  }
  return created;
}

/** Runs both container rules for one workspace, stopping when the night's D1 query budget runs low; the rest waits for the next night. */
export async function runContainers(workspaceId: string, now = Date.now()): Promise<number> {
  if (queriesLeft() < QUERY_RESERVE) return 0;
  const archives = await runArchives(workspaceId, now);
  if (queriesLeft() < QUERY_RESERVE) return archives;
  return archives + (await runMoves(workspaceId, now));
}
