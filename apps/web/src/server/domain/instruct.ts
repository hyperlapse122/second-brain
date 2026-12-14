import { chat } from "@tanstack/ai";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { CONTAINER_KINDS } from "../../shared/enums.ts";
import { fastModel, hasLlm } from "../ai/llm.ts";
import { db } from "../db/client.ts";
import { containers, type Container, type ContainerKind, type Note } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { invalid } from "./errors.ts";
import { loadNote, moveNote, trashNote } from "./notes.ts";
import { createContainer } from "./organize.ts";

export const MAX_INSTRUCTION_CHARS = 500;

const ModelPlan = z.object({
  action: z.enum(["move", "create", "trash", "unclear"]).meta({
    description:
      "move: file the note into a listed container. create: the owner says it belongs somewhere new, so create a container and file it there. trash: the owner wants it gone. unclear: the instruction does not say where it goes.",
  }),
  containerId: z.string().nullable().meta({ description: "For move, the id of a listed container. Else null." }),
  newContainer: z
    .object({
      kind: z.enum(CONTAINER_KINDS).meta({
        description:
          "project: a goal with an end. area: an ongoing responsibility with no end date. resource: a topic of interest or reference material.",
      }),
      name: z.string().meta({ description: "Short name in the owner's language, at most 60 characters." }),
      description: z.string().meta({ description: "One sentence on what belongs here." }),
      outcome: z.string().meta({ description: "For a project, the finished state in one sentence. Else an empty string." }),
    })
    .nullable()
    .meta({ description: "For create, the container to make. Else null." }),
  reply: z.string().meta({ description: "For unclear, one short Korean sentence asking what the owner meant. Else an empty string." }),
});

type ModelPlan = z.infer<typeof ModelPlan>;

export interface NewContainer {
  kind: ContainerKind;
  name: string;
  description: string;
  outcome: string;
}

export type Plan =
  | { action: "move"; container: Pick<Container, "id" | "name" | "kind"> }
  | { action: "create"; container: NewContainer }
  | { action: "trash" }
  | { action: "unclear"; reply: string };

const UNCLEAR_FALLBACK = "어디로 보낼지 알아듣지 못했어요. 프로젝트나 영역 이름을 넣어 다시 말해 주세요.";

/** Turns the model's flat answer into a plan the caller can act on, or into `unclear` when it does not hold together. */
export function toPlan(raw: ModelPlan, options: readonly Pick<Container, "id" | "name" | "kind">[]): Plan {
  if (raw.action === "trash") return { action: "trash" };
  if (raw.action === "move") {
    const container = options.find((c) => c.id === raw.containerId);
    if (container) return { action: "move", container };
  }
  if (raw.action === "create" && raw.newContainer) {
    const name = raw.newContainer.name.trim().slice(0, 120);
    if (name) {
      // The model sometimes asks to create what already exists; file into that one instead of making a twin.
      const existing = options.find((c) => c.kind === raw.newContainer!.kind && c.name.toLowerCase() === name.toLowerCase());
      if (existing) return { action: "move", container: existing };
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
    .select({ id: containers.id, kind: containers.kind, name: containers.name, description: containers.description })
    .from(containers)
    .where(and(eq(containers.workspaceId, note.workspaceId), eq(containers.status, "active")))
    .limit(100);
  const prompt = [
    "The owner of a personal knowledge base organized with Tiago Forte's PARA method is filing a note from the inbox.",
    "Decide what to do with the note from the owner's instruction. The instruction wins over your own reading of the note.",
    "Prefer a listed container when the instruction names or clearly means one. Choose create only when the owner says it is new or nothing listed fits what they said.",
    "When you create, pick the kind from what the owner said, and name the container after the work or topic the note is about, not after the note itself.",
    `Containers in this workspace (id | kind | name | description):\n${
      options.map((c) => `${c.id} | ${c.kind} | ${c.name} | ${c.description.slice(0, 120)}`).join("\n") || "(none)"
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

/** Reuses a same-named container of that kind, so a retried instruction never makes a second one. */
async function ensureContainer(access: Access, workspaceId: string, input: NewContainer): Promise<{ container: Container; created: boolean }> {
  const existing = await db()
    .select()
    .from(containers)
    .where(
      and(
        eq(containers.workspaceId, workspaceId),
        eq(containers.kind, input.kind),
        sql`lower(${containers.name}) = lower(${input.name})`,
      ),
    )
    .get();
  if (existing) return { container: existing, created: false };
  return { container: await createContainer(access, { workspace: workspaceId, ...input }), created: true };
}

export type InstructionResult =
  | { outcome: "moved"; note: Note; container: Pick<Container, "id" | "name" | "kind">; created: boolean }
  | { outcome: "trashed"; note: Note };

export async function instructNote(access: Access, id: string, instruction: string): Promise<InstructionResult> {
  assertCanWrite(access);
  const text = instruction.trim();
  if (!text) throw invalid("Instruction is empty");
  if (text.length > MAX_INSTRUCTION_CHARS) throw invalid(`Instruction exceeds ${MAX_INSTRUCTION_CHARS} characters`);
  if (!hasLlm()) throw invalid("AI is not configured, so natural-language filing is unavailable");
  const note = await loadNote(access, id);
  const plan = await planInstruction(note, text);
  switch (plan.action) {
    case "unclear":
      throw invalid(plan.reply);
    case "trash":
      return { outcome: "trashed", note: await trashNote(access, note.id) };
    case "move":
      return { outcome: "moved", note: await moveNote(access, note.id, { container: plan.container.id }), container: plan.container, created: false };
    case "create": {
      const { container, created } = await ensureContainer(access, note.workspaceId, plan.container);
      return { outcome: "moved", note: await moveNote(access, note.id, { container: container.id }), container, created };
    }
  }
}
