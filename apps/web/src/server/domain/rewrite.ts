import { chat } from "@tanstack/ai";
import { z } from "zod";
import { fastModel, hasLlm } from "../ai/llm.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { invalid } from "./errors.ts";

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

async function proposeChanges<S extends z.ZodType>(what: string, schema: S, input: RewriteInput): Promise<z.infer<S>> {
  const prompt = [
    `The owner of a personal knowledge base organized with Tiago Forte's PARA method is editing ${what}.`,
    "Change the fields below as the instruction says. Return a new value only for a field the instruction changes, and null for every other field.",
    "Write in the language the fields are already written in.",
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

/**
 * Turns the owner's natural-language instruction into changes to an edit form's fields, null for each field left alone.
 * It saves nothing: the form shows the result and the owner saves it through the usual path.
 */
export async function rewriteDraft<T extends RewriteInput>(access: Access, input: T): Promise<RewriteChanges<T["target"]>> {
  assertCanWrite(access);
  const instruction = input.instruction.trim();
  if (!instruction) throw invalid("Instruction is empty");
  if (instruction.length > MAX_REWRITE_INSTRUCTION_CHARS) throw invalid(`Instruction exceeds ${MAX_REWRITE_INSTRUCTION_CHARS} characters`);
  if (!hasLlm()) throw invalid("AI is not configured, so natural-language editing is unavailable");
  const request = { ...input, instruction };
  const changes =
    request.target === "container"
      ? tidyContainer(await proposeChanges("a PARA container (a project, area, or resource)", ContainerChanges, request))
      : tidyNote(await proposeChanges("a note", NoteChanges, request));
  return changes as RewriteChanges<T["target"]>;
}
