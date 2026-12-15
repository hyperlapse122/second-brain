/** A `LIKE` pattern that matches `term` anywhere; pair it with `ESCAPE '\'` so `%`, `_`, and `\` in the term stay literal. */
export function containsPattern(term: string): string {
  return `%${term.replace(/[%_\\]/g, "\\$&")}%`;
}
