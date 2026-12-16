import { and, desc, inArray, isNull } from "drizzle-orm";
import { db } from "../db/client.ts";
import { notes, type Note } from "../db/schema.ts";
import { readScope, type Access } from "./access.ts";
import { titleOrContentContains } from "./like.ts";

/**
 * Notes for the dashboard's `@` menu. A plain substring match on title and content, because the menu asks on every
 * keystroke and recall would embed each one. The newest edits come first, and an empty query lists the latest notes.
 */
export async function findNotesForMention(
  access: Access,
  query: string,
  { workspace, limit = 6 }: { workspace?: string; limit?: number } = {},
): Promise<Note[]> {
  const scope = await readScope(access, workspace);
  if (scope.length === 0) return [];
  const term = query.trim();
  const rows = await db()
    .select()
    .from(notes)
    .where(and(inArray(notes.workspaceId, scope), isNull(notes.deletedAt)))
    .orderBy(desc(notes.updatedAt));
  const matched = term ? rows.filter((note) => titleOrContentContains(note, term)) : rows;
  return matched.slice(0, limit);
}
