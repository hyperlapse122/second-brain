import type { NoteRow } from "@h82/brain-api";

/** The server keeps `suggested` after a move, so it counts only while the note is still in the Inbox. */
export const suggestionOf = (note: Pick<NoteRow, "container" | "suggested">): NoteRow["suggested"] => (note.container === null ? note.suggested : null);
