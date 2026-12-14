import type { Access } from "./access.ts";
import { loadNote } from "./notes.ts";

/** The original email behind a note, as a reader (Ask, MCP) gets it, or the reason there is none. */
export type NoteOriginal = { found: true; text: string; url: string | null } | { found: false; message: string };

/**
 * Reads the email a mail note summarizes, for a caller that may read the note. The original is at most the body cap
 * plus the attachment budget, so it is returned whole. Reading never changes the note.
 */
export async function readNoteOriginal(access: Access, id: string): Promise<NoteOriginal> {
  await loadNote(access, id);
  // Loaded on use: it reaches the mailbox through the integrations layer, which the read tools need only here.
  const { readMailOriginal } = await import("../integrations/mail/original.ts");
  try {
    const read = await readMailOriginal(id);
    if (!read) return { found: false, message: "This note was not made from an email." };
    if (read.state === "gone") return { found: false, message: "The mailbox no longer has this email. Only the note's summary remains." };
    if (read.state === "unavailable") return { found: false, message: `The original email cannot be read now: ${read.reason}.` };
    return { found: true, text: read.text, url: read.url };
  } catch (error) {
    return { found: false, message: `The mailbox could not be read: ${error instanceof Error ? error.message : String(error)}` };
  }
}
