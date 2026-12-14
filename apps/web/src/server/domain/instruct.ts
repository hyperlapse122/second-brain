import { chat } from "@tanstack/ai";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { fastModel, hasLlm } from "../ai/llm.ts";
import { db } from "../db/client.ts";
import { containers, type Container, type NewContainer, type Note } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { invalid } from "./errors.ts";
import { NewContainerShape } from "./new-container.ts";
import { loadNote, moveNote, trashNote } from "./notes.ts";
import { ensureContainer, updateContainer } from "./organize.ts";
import { nameKey } from "../../shared/names.ts";

export const MAX_INSTRUCTION_CHARS = 500;

const ModelPlan = z.object({
  action: z.enum(["move", "create", "trash", "unclear"]).meta({
    description:
      "move: file the note into a listed container. create: the owner says it belongs somewhere new, so create a container and file it there. trash: the owner wants it gone. unclear: the instruction does not say where it goes.",
  }),
  containerId: z.string().nullable().meta({ description: "For move, the id of a listed container. Else null." }),
  newContainer: NewContainerShape
    .nullable()
    .meta({ description: "For create, the container to make. Else null." }),
  update: z
    .object({
      name: z.string().nullable().meta({ description: "The container's new name. Null to keep it." }),
      description: z.string().nullable().meta({ description: "The container's full new description. Null to keep it." }),
      outcome: z.string().nullable().meta({ description: "For a project, its new finished state in one sentence. Null to keep it." }),
    })
    .nullable()
    .meta({
      description:
        "For move, only when the owner says the target container's own definition changed, such as a project's goal or stage moving on: the fields that change. Else null.",
    }),
  reply: z.string().meta({ description: "For unclear, one short Korean sentence asking what the owner meant. Else an empty string." }),
});

type ModelPlan = z.infer<typeof ModelPlan>;

/** The fields of a container that an instruction may rewrite. */
export type ContainerDefinition = Pick<Container, "name" | "description" | "outcome">;

type Option = Pick<Container, "id" | "kind"> & ContainerDefinition;

/** The fields an instruction changes on a container, and what those fields were, for undo. */
export interface DefinitionChange {
  patch: Partial<ContainerDefinition>;
  previous: Partial<ContainerDefinition>;
}

/** How much of each description and outcome the model sees. A field longer than this it never rewrites, since it saw only part of it. */
const SHOWN_CHARS = 300;

export type Plan =
  | { action: "move"; container: Pick<Container, "id" | "name" | "kind">; update: DefinitionChange | null }
  | { action: "create"; container: NewContainer }
  | { action: "trash" }
  | { action: "unclear"; reply: string };

const UNCLEAR_FALLBACK = "어디로 보낼지 알아듣지 못했어요. 프로젝트나 영역 이름을 넣어 다시 말해 주세요.";

/**
 * Keeps only the fields the model actually changed. A blank or an echo of the listed value changes nothing, and nor does
 * a rewrite of a field the model saw cut short. Nobody reviews this change before it is saved, so it never clears a field.
 */
function changedDefinition(raw: ModelPlan["update"], current: Option): DefinitionChange | null {
  if (!raw) return null;
  const rewrite = (value: string | null, was: string, max: number) => {
    const next = value?.trim().slice(0, max);
    return next && next !== was.trim() && was.length <= SHOWN_CHARS ? next : was;
  };
  const next: ContainerDefinition = {
    name: rewrite(raw.name, current.name, 120),
    description: rewrite(raw.description, current.description, 2000),
    outcome: current.kind === "project" ? rewrite(raw.outcome, current.outcome, 2000) : current.outcome,
  };
  const keys = (Object.keys(next) as (keyof ContainerDefinition)[]).filter((key) => next[key] !== current[key]);
  if (keys.length === 0) return null;
  return {
    patch: Object.fromEntries(keys.map((key) => [key, next[key]])),
    previous: Object.fromEntries(keys.map((key) => [key, current[key]])),
  };
}

/** Turns the model's flat answer into a plan the caller can act on, or into `unclear` when it does not hold together. */
export function toPlan(raw: ModelPlan, options: readonly Option[]): Plan {
  if (raw.action === "trash") return { action: "trash" };
  if (raw.action === "move") {
    const option = options.find((c) => c.id === raw.containerId);
    if (option) return { action: "move", container: { id: option.id, name: option.name, kind: option.kind }, update: changedDefinition(raw.update, option) };
  }
  if (raw.action === "create" && raw.newContainer) {
    const name = raw.newContainer.name.trim().slice(0, 120);
    if (name) {
      // The model sometimes asks to create what already exists; file into that one instead of making a twin.
      const existing = options.find((c) => c.kind === raw.newContainer!.kind && nameKey(c.name) === nameKey(name));
      if (existing) return { action: "move", container: { id: existing.id, name: existing.name, kind: existing.kind }, update: null };
      return {
        action: "create",
        container: {
          kind: raw.newContainer.kind,
          name,
          description: raw.newContainer.description.trim(),
          outcome: raw.newContainer.kind === "project" ? raw.newContainer.outcome.trim() : "",
        },
      };
    }
  }
  return { action: "unclear", reply: raw.reply.trim() || UNCLEAR_FALLBACK };
}

async function planInstruction(note: Note, instruction: string): Promise<Plan> {
  const options = await db()
    .select({ id: containers.id, kind: containers.kind, name: containers.name, description: containers.description, outcome: containers.outcome })
    .from(containers)
    .where(and(eq(containers.workspaceId, note.workspaceId), eq(containers.status, "active")))
    .limit(100);
  const prompt = [
    "The owner of a personal knowledge base organized with Tiago Forte's PARA method is filing a note from the inbox.",
    "Decide what to do with the note from the owner's instruction. The instruction wins over your own reading of the note.",
    "Prefer a listed container when the instruction names or clearly means one. Choose create only when the owner says it is new or nothing listed fits what they said.",
    "When the instruction says what the note means for a listed container, such as a project's goal being reached or changing, file the note there and also give the container's updated definition.",
    "When you create, pick the kind from what the owner said, and name the container after the work or topic the note is about, not after the note itself.",
    `Containers in this workspace, one JSON object per line:\n${
      options
        .map((c) => JSON.stringify({ id: c.id, kind: c.kind, name: c.name, description: c.description.slice(0, SHOWN_CHARS), outcome: c.outcome.slice(0, SHOWN_CHARS) }))
        .join("\n") || "(none)"
    }`,
    "<note>",
    note.title ? `Title: ${note.title}` : "",
    note.content.slice(0, 6_000),
    "</note>",
    `<instruction>${instruction}</instruction>`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const raw = await chat({
    adapter: await fastModel(),
    threadId: `instruct:${note.id}`,
    messages: [{ role: "user", content: prompt }],
    outputSchema: ModelPlan,
  });
  return toPlan(raw, options);
}

export type InstructionResult =
  | {
      outcome: "moved";
      note: Note;
      container: Pick<Container, "id" | "name" | "kind">;
      created: boolean;
      /** The definition before the instruction rewrote it, for undo. Null when it was left alone. */
      previous: Partial<ContainerDefinition> | null;
    }
  | { outcome: "trashed"; note: Note };

export async function instructNote(access: Access, id: string, instruction: string): Promise<InstructionResult> {
  assertCanWrite(access);
  const text = instruction.trim();
  if (!text) throw invalid("Instruction is empty");
  if (text.length > MAX_INSTRUCTION_CHARS) throw invalid(`Instruction exceeds ${MAX_INSTRUCTION_CHARS} characters`);
  if (!hasLlm()) throw invalid("AI is not configured, so natural-language filing is unavailable");
  const note = await loadNote(access, id);
  // Checked before the plan: a create would otherwise make its container and then fail on the move, leaving it empty.
  if (note.deletedAt) throw invalid("Restore the note from the trash before changing it");
  const plan = await planInstruction(note, text);
  switch (plan.action) {
    case "unclear":
      throw invalid(plan.reply);
    case "trash":
      return { outcome: "trashed", note: await trashNote(access, note.id) };
    case "move": {
      const moved = await moveNote(access, note.id, { container: plan.container.id });
      if (!plan.update) return { outcome: "moved", note: moved, container: plan.container, created: false, previous: null };
      const after = await updateContainer(access, plan.container.id, plan.update.patch);
      return { outcome: "moved", note: moved, container: { id: after.id, name: after.name, kind: after.kind }, created: false, previous: plan.update.previous };
    }
    case "create": {
      const { container, created } = await ensureContainer(access, note.workspaceId, plan.container);
      return { outcome: "moved", note: await moveNote(access, note.id, { container: container.id }), container, created, previous: null };
    }
  }
}
