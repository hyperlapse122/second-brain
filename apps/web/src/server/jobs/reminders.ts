import { and, asc, eq, isNotNull, isNull, lte } from "drizzle-orm";
import { db } from "../db/client.ts";
import { notes } from "../db/schema.ts";
import { broadcast, countSubscriptions, pushConfigured } from "../push/send.ts";

const WINDOW_MS = 15 * 60_000;
const MAX_PER_RUN = 8;

const clip = (text: string, n: number) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

export async function sendDueReminders(now = Date.now()): Promise<number> {
  if (!pushConfigured() || (await countSubscriptions()) === 0) return 0;
  const due = await db()
    .select()
    .from(notes)
    .where(and(isNotNull(notes.dueAt), lte(notes.dueAt, now + WINDOW_MS), isNull(notes.remindedAt), isNull(notes.doneAt), isNull(notes.deletedAt)))
    .orderBy(asc(notes.dueAt))
    .limit(MAX_PER_RUN);
  let reminded = 0;
  for (const note of due) {
    try {
      const overdue = note.dueAt! < now - 60_000;
      const result = await broadcast({
        title: clip(note.title || note.content, 80),
        body: overdue ? "Overdue" : `Due ${new Date(note.dueAt!).toISOString().slice(11, 16)} UTC`,
        url: `/notes/${note.id}`,
        tag: `due-${note.id}`,
      });
      if (result.sent > 0) {
        await db().update(notes).set({ remindedAt: now }).where(eq(notes.id, note.id));
        reminded++;
      }
    } catch (error) {
      console.error("reminder failed", note.id, error);
    }
  }
  return reminded;
}
