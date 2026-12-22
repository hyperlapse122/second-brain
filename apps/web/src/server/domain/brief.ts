import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, notInArray } from "drizzle-orm";
import { db } from "../db/client.ts";
import { inboxNote, notes, type Note } from "../db/schema.ts";
import { CALENDAR_NOTE_SOURCES } from "../../shared/enums.ts";
import { readScope, type Access } from "./access.ts";
import { countPendingDreams } from "./dreams/proposals.ts";
import { listContainers, type ContainerSummary } from "./organize.ts";

const DAY = 86_400_000;
const STALE_PROJECT_DAYS = 14;

export interface Brief {
  overdue: Note[];
  upcoming: Note[];
  inbox: { count: number; oldest: Note[] };
  staleProjects: ContainerSummary[];
  latestReview: Note | null;
  capturedThisWeek: number;
  dreams: { pending: number };
}

export async function brief(access: Access, workspace?: string): Promise<Brief> {
  const scope = await readScope(access, workspace);
  const now = Date.now();
  const live = and(inArray(notes.workspaceId, scope), isNull(notes.deletedAt));
  const open = and(live, isNotNull(notes.dueAt), isNull(notes.doneAt));
  const inbox = and(live, inboxNote);
  const [overdue, upcoming, inboxCount, inboxOldest, latestReview, week, projects, pendingDreams] = await Promise.all([
    db().select().from(notes).where(and(open, lt(notes.dueAt, now), notInArray(notes.source, [...CALENDAR_NOTE_SOURCES]))).orderBy(asc(notes.dueAt)).limit(20),
    db()
      .select()
      .from(notes)
      .where(and(open, gte(notes.dueAt, now), lte(notes.dueAt, now + 7 * DAY)))
      .orderBy(asc(notes.dueAt))
      .limit(20),
    db().select({ n: count() }).from(notes).where(inbox).get(),
    db().select().from(notes).where(inbox).orderBy(asc(notes.createdAt)).limit(5),
    db().select().from(notes).where(and(live, eq(notes.kind, "review"))).orderBy(desc(notes.createdAt)).limit(1).get(),
    db().select({ n: count() }).from(notes).where(and(live, gte(notes.createdAt, now - 7 * DAY))).get(),
    listContainers(access, { workspace, kind: "project", status: "active" }),
    countPendingDreams(scope),
  ]);
  const staleProjects = projects.filter(
    (p) => (p.lastActivityAt ?? p.createdAt) < now - STALE_PROJECT_DAYS * DAY,
  );
  return {
    overdue,
    upcoming,
    inbox: { count: inboxCount?.n ?? 0, oldest: inboxOldest },
    staleProjects,
    latestReview: latestReview ?? null,
    capturedThisWeek: week?.n ?? 0,
    dreams: { pending: pendingDreams },
  };
}
