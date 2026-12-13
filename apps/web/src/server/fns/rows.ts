import type { Note } from "../db/schema.ts";

export type NoteRow = Omit<Note, "content" | "highlights"> & { preview: string; contentLength: number };

const PREVIEW_CHARS = 280;

export function toRow(note: Note): NoteRow {
  const { content, highlights: _highlights, ...rest } = note;
  return { ...rest, preview: content.slice(0, PREVIEW_CHARS), contentLength: content.length };
}
