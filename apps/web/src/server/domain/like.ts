import { or, sql, type SQL } from "drizzle-orm";
import { notes } from "../db/schema.ts";

/** A `LIKE` pattern that matches `term` anywhere; pair it with `ESCAPE '\'` so `%`, `_`, and `\` in the term stay literal. */
function containsPattern(term: string): string {
  return `%${term.replace(/[%_\\]/g, "\\$&")}%`;
}

/** A condition on `notes` that holds when the title or the content contains `term`, with no character of it special. */
export function titleOrContentContains(term: string): SQL {
  const pattern = containsPattern(term);
  return or(sql`${notes.title} LIKE ${pattern} ESCAPE '\\'`, sql`${notes.content} LIKE ${pattern} ESCAPE '\\'`)!;
}
