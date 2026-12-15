import { and, desc, inArray, isNull, or, sql } from "drizzle-orm";
import { db } from "../db/client.ts";
import { notes, type Note } from "../db/schema.ts";
import { readScope, type Access } from "./access.ts";
import { containsPattern } from "./like.ts";

/**
 * Notes for the dashboard's `@` menu. A plain `LIKE` on title and content, because the menu asks on every keystroke and
 * recall would embed each one. The newest edits come first, and an empty query lists the latest notes.
 */
export async function findNotesForMention(
  access: Access,
  query: string,
  { workspace, limit = 6 }: { workspace?: string; limit?: number } = {},
): Promise<Note[]> {
  const scope = await readScope(access, workspace);
  if (scope.length === 0) return [];
  const term = query.trim();
  const pattern = containsPattern(term);
  return db()
    .select()
    .from(notes)
    .where(
      and(
        inArray(notes.workspaceId, scope),
        isNull(notes.deletedAt),
        term ? or(sql`${notes.title} LIKE ${pattern} ESCAPE '\\'`, sql`${notes.content} LIKE ${pattern} ESCAPE '\\'`) : undefined,
      ),
    )
    .orderBy(desc(notes.updatedAt))
    .limit(limit);
}
