import { chat } from "@tanstack/ai";
import { z } from "zod";
import { MAX_RECONCILE_CHARS } from "../../shared/limits.ts";
import { seoulDate } from "../../shared/seoul.ts";
import { fastModel, hasLlm } from "../ai/llm.ts";
import type { Note } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { invalid } from "./errors.ts";
import { loadNote, updateNote, type NotePatch } from "./notes.ts";

export const MAX_REWRITE_INSTRUCTION_CHARS = 500;

export const ContainerFields = z.object({ name: z.string(), description: z.string(), outcome: z.string() });
export const NoteFields = z.object({ title: z.string(), summary: z.string(), highlights: z.array(z.string()), content: z.string() });

const UNCHANGED = "Null when the instruction does not change it.";

const ContainerChanges = z.object({
  name: z.string().nullable().meta({ description: `New short name in the owner's language. ${UNCHANGED}` }),
  description: z.string().nullable().meta({ description: `New description of what belongs here. ${UNCHANGED}` }),
  outcome: z.string().nullable().meta({ description: `For a project, its new finished state in one sentence. ${UNCHANGED}` }),
});

const NoteChanges = z.object({
  title: z.string().nullable().meta({ description: `New title. ${UNCHANGED}` }),
  summary: z.string().nullable().meta({ description: `New summary of one or two sentences. ${UNCHANGED}` }),
  highlights: z.array(z.string()).nullable().meta({ description: `The full new list of highlights, one sentence each. ${UNCHANGED}` }),
  content: z.string().nullable().meta({ description: `The full new Markdown body, never empty. ${UNCHANGED}` }),
});

type ContainerChanges = z.infer<typeof ContainerChanges>;
type NoteChanges = z.infer<typeof NoteChanges>;

const trimTo = (value: string | null, max: number) => (value === null ? null : value.trim().slice(0, max));

/** Caps each change at what the container's save path accepts. A blank name means the model had nothing to say. */
const tidyContainer = (c: ContainerChanges): ContainerChanges => ({
  name: trimTo(c.name, 120) || null,
  description: trimTo(c.description, 2000),
  outcome: trimTo(c.outcome, 2000),
});

/** Caps each change at what the note's save path accepts. A note body can never be blank. */
const tidyNote = (c: NoteChanges): NoteChanges => ({
  title: trimTo(c.title, 200),
  summary: trimTo(c.summary, 5000),
  // The editor keeps highlights one per line, so a highlight must not hold a line break.
  highlights: c.highlights?.map((h) => h.replace(/\s+/g, " ").trim().slice(0, 2000)).filter(Boolean).slice(0, 50) ?? null,
  content: c.content?.trim() ? c.content.slice(0, 100_000) : null,
});

const RECONCILE_RULE =
  "The instruction may instead be new information or a correction rather than a command. Then reconcile it with the note: work it into the place where it belongs, rewrite or remove whatever it makes outdated, and bring the summary and highlights in line with the new body. Never just tack it onto the end.";

async function proposeChanges<S extends z.ZodType>(what: string, schema: S, input: RewriteInput): Promise<z.infer<S>> {
  const prompt = [
    `The owner of a personal knowledge base organized with Tiago Forte's PARA method is editing ${what}.`,
    "Change the fields below as the instruction says. Return a new value only for a field the instruction changes, and null for every other field.",
    ...(input.target === "note" ? [RECONCILE_RULE] : []),
    "Write in the language the fields are already written in.",
    `Today is ${seoulDate(Date.now())} (Asia/Seoul). Turn relative dates in the instruction, such as today or next week, into absolute dates.`,
    `<fields>${JSON.stringify(input.fields)}</fields>`,
    `<instruction>${input.instruction}</instruction>`,
  ].join("\n\n");
  const changes = await chat({
    adapter: await fastModel(),
    threadId: `rewrite:${input.target}:${crypto.randomUUID()}`,
    messages: [{ role: "user", content: prompt }],
    outputSchema: schema,
  });
  // chat() parses the answer with `schema`; its result type just does not follow a generic schema.
  return changes as z.infer<S>;
}

export type RewriteInput =
  | { target: "container"; fields: z.infer<typeof ContainerFields>; instruction: string }
  | { target: "note"; fields: z.infer<typeof NoteFields>; instruction: string };

export type RewriteChanges<T extends RewriteInput["target"]> = { container: ContainerChanges; note: NoteChanges }[T];

function cleanInstruction(access: Access, text: string, max: number): string {
  assertCanWrite(access);
  const instruction = text.trim();
  if (!instruction) throw invalid("Instruction is empty");
  if (instruction.length > max) throw invalid(`Instruction exceeds ${max} characters`);
  if (!hasLlm()) throw invalid("AI is not configured, so natural-language editing is unavailable");
  return instruction;
}

/**
 * Turns the owner's natural-language instruction into changes to an edit form's fields, null for each field left alone.
 * It saves nothing: the form shows the result and the owner saves it through the usual path.
 */
export async function rewriteDraft<T extends RewriteInput>(access: Access, input: T): Promise<RewriteChanges<T["target"]>> {
  const request = { ...input, instruction: cleanInstruction(access, input.instruction, MAX_REWRITE_INSTRUCTION_CHARS) };
  const changes =
    request.target === "container"
      ? tidyContainer(await proposeChanges("a PARA container (a project, area, or resource)", ContainerChanges, request))
      : tidyNote(await proposeChanges("a note", NoteChanges, request));
  return changes as RewriteChanges<T["target"]>;
}

/**
 * Folds new information or a correction into a note and saves the result, so the note stays one current document
 * instead of growing a tail of dated additions. The write fails as stale if the note changed while the model worked.
 * A blank field from the model counts as unchanged: a reconcile adds to a note, and the owner can clear a field by editing.
 */
export async function reconcileNote(access: Access, id: string, text: string): Promise<{ note: Note; changed: boolean }> {
  const instruction = cleanInstruction(access, text, MAX_RECONCILE_CHARS);
  const note = await loadNote(access, id);
  if (note.deletedAt) throw invalid("Restore the note from the trash before changing it");
  const fields = { title: note.title, summary: note.summary, highlights: note.highlights, content: note.content };
  const changes = tidyNote(await proposeChanges("a note", NoteChanges, { target: "note", fields, instruction }));
  const patch: NotePatch = {};
  for (const key of ["title", "summary", "highlights", "content"] as const) {
    const value = changes[key];
    if (value?.length && JSON.stringify(value) !== JSON.stringify(fields[key])) Object.assign(patch, { [key]: value });
  }
  if (Object.keys(patch).length === 0) return { note, changed: false };
  return { note: await updateNote(access, id, patch, note.version), changed: true };
}
