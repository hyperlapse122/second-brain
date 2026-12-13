import { desc, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { events, noteVersions, type Note, type NoteVersion } from "../db/schema.ts";
import { assertCanRead, canRead, type Access } from "./access.ts";
import { invalid } from "./errors.ts";
import { loadNote, restoreNote, writeNote } from "./notes.ts";

const REVERT = "revert";

function restoredVersion(snapshot: Pick<NoteVersion, "reason" | "version">): number | null {
  if (snapshot.reason === REVERT) return snapshot.version - 1;
  const match = /^revert:(\d+)$/.exec(snapshot.reason);
  return match ? Number(match[1]) : null;
}

function undoTarget(snapshots: readonly NoteVersion[]): NoteVersion | null {
  let ceiling = Number.POSITIVE_INFINITY;
  for (const snapshot of snapshots) {
    if (snapshot.version >= ceiling) continue;
    const restored = restoredVersion(snapshot);
    if (restored === null) return snapshot;
    ceiling = restored;
  }
  return null;
}

export async function undoNote(access: Access, id: string): Promise<{ note: Note; undid: string }> {
  const note = await loadNote(access, id);
  if (note.deletedAt) return { note: await restoreNote(access, id), undid: "trash" };
  const snapshots = await db().select().from(noteVersions).where(eq(noteVersions.noteId, id)).orderBy(desc(noteVersions.version)).limit(500);
  const target = undoTarget(snapshots);
  if (!target) throw invalid("This note has no earlier version");
  assertCanRead(access, target.workspaceId);
  const restored = await writeNote(
    access,
    note,
    {
      title: target.title,
      content: target.content,
      tags: target.tags,
      status: target.status,
      kind: target.kind,
      containerId: target.containerId,
      workspaceId: target.workspaceId,
      dueAt: target.dueAt,
      doneAt: target.doneAt,
      ...(target.highlights ? { summary: target.summary ?? "", highlights: target.highlights } : {}),
    },
    REVERT,
    { snapshotReason: `${REVERT}:${target.version}` },
  );
  return { note: restored, undid: target.reason };
}

export async function noteHistory(
  access: Access,
  id: string,
): Promise<{ versions: NoteVersion[]; events: Array<typeof events.$inferSelect> }> {
  await loadNote(access, id);
  const [versions, evs] = await Promise.all([
    db().select().from(noteVersions).where(eq(noteVersions.noteId, id)).orderBy(desc(noteVersions.version)).limit(50),
    db().select().from(events).where(eq(events.noteId, id)).orderBy(desc(events.createdAt)).limit(100),
  ]);
  return {
    versions: versions.filter((v) => canRead(access, v.workspaceId)),
    events: evs.filter((e) => e.workspaceId === null || canRead(access, e.workspaceId)),
  };
}
