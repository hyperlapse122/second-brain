/** Whether `term` appears in the note's title or content, compared case-insensitively. */
export function titleOrContentContains(note: { title: string; content: string }, term: string): boolean {
  const needle = term.toLowerCase();
  return note.title.toLowerCase().includes(needle) || note.content.toLowerCase().includes(needle);
}
