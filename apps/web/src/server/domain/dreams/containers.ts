import { and, eq, isNull, lte, max } from "drizzle-orm";
import { db } from "../../db/client.ts";
import { queriesLeft } from "../../db/query-budget.ts";
import { containers, inboxNote, notes } from "../../db/schema.ts";
import { dreamKeys, insertDream, QUERY_RESERVE, recurringKey } from "./proposals.ts";

const DAY = 86_400_000;
/** A project whose deadline passed this long ago is proposed for archiving. */
const OVERDUE_DAYS = 1;
/** A project with no activity for this long is proposed for archiving. */
const QUIET_DAYS = 14;
/** An inbox note waits this long for the owner to accept the classifier's suggestion before the dream proposes it. */
const INBOX_DAYS = 1;
/** Move proposals stored per workspace per run. */
const MAX_MOVES = 100;

/** Proposes archiving each active project whose deadline passed more than OVERDUE_DAYS ago or that has been quiet for QUIET_DAYS. Returns how many proposals it stored. */
async function runArchives(workspaceId: string, now: number): Promise<number> {
  const projects = await db()
    .select({
      id: containers.id,
      version: containers.version,
      deadlineAt: containers.deadlineAt,
      createdAt: containers.createdAt,
      updatedAt: containers.updatedAt,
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
    const key = recurringKey(known, `archive:${project.id}`);
    if (key === null) continue;
    const editedAt = Math.max(project.updatedAt, project.createdAt);
    const overdueDays = project.deadlineAt === null ? 0 : Math.floor((now - project.deadlineAt) / DAY);
    const quietDays = Math.floor((now - Math.max(project.lastNoteAt ?? 0, editedAt)) / DAY);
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

/** Proposes filing an inbox note into the existing container the classifier suggested, once it has waited INBOX_DAYS. At most MAX_MOVES a run, oldest first. Returns how many proposals it stored. */
async function runMoves(workspaceId: string, now: number): Promise<number> {
  const candidates = await db()
    .select({ id: notes.id, version: notes.version, createdAt: notes.createdAt, suggestion: notes.suggestion })
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt), inboxNote, lte(notes.createdAt, now - INBOX_DAYS * DAY)))
    .orderBy(notes.createdAt, notes.id);
  const suggestedIds = [
    ...new Set(
      candidates.flatMap((note) => (note.suggestion?.type === "existing" ? [note.suggestion.containerId] : [])),
    ),
  ];
  if (suggestedIds.length === 0) return 0;
  const [targets, known] = await Promise.all([
    db()
      .select({ id: containers.id, name: containers.name, version: containers.version })
      .from(containers)
      .where(and(eq(containers.workspaceId, workspaceId), eq(containers.status, "active"))),
    dreamKeys(workspaceId),
  ]);
  const targetById = new Map(targets.map((target) => [target.id, target]));
  const waiting = candidates
    .flatMap((note) => {
      if (note.suggestion?.type !== "existing") return [];
      const container = targetById.get(note.suggestion.containerId);
      if (!container) return [];
      const key = `move:${note.id}:${container.id}`;
      if (known.has(key)) return [];
      return [{ note, container, key }];
    })
    .slice(0, MAX_MOVES);
  let created = 0;
  for (const { note, container, key } of waiting) {
    if (queriesLeft() < QUERY_RESERVE) break;
    const stored = await insertDream({
      workspaceId,
      key,
      change: { kind: "move", noteId: note.id, containerId: container.id },
      reason: `분류 제안대로 「${container.name}」 컨테이너로 옮기자고 제안해요. 하루 넘게 인박스에 있었어요.`,
      basis: { [note.id]: note.version, [container.id]: container.version },
    });
    if (stored) created++;
  }
  return created;
}

/** Runs both container rules for one workspace, stopping when the run's D1 query budget runs low; the rest waits for the next run. */
export async function runContainers(workspaceId: string, now = Date.now()): Promise<number> {
  if (queriesLeft() < QUERY_RESERVE) return 0;
  const archives = await runArchives(workspaceId, now);
  if (queriesLeft() < QUERY_RESERVE) return archives;
  return archives + (await runMoves(workspaceId, now));
}
