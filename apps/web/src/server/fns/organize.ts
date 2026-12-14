import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { CONTAINER_KINDS, LIFECYCLE_STATUSES, WORKSPACE_COLORS, WORKSPACE_KINDS } from "../../shared/enums.ts";
import { MAX_INSTRUCTION_CHARS, instructNote } from "../domain/instruct.ts";
import { MAX_CONTENT_CHARS, acceptSuggestion } from "../domain/notes.ts";
import { ContainerFields, MAX_REWRITE_INSTRUCTION_CHARS, NoteFields, rewriteDraft } from "../domain/rewrite.ts";
import {
  createContainer,
  createWorkspace,
  getContainer,
  listContainers,
  listWorkspaces,
  updateContainer,
  updateWorkspace,
} from "../domain/organize.ts";
import { ownerOnly } from "./middleware.ts";
import { toRow } from "./rows.ts";

const color = z.enum(WORKSPACE_COLORS);
const lifecycle = z.enum(LIFECYCLE_STATUSES);

export const listWorkspacesFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(({ context }) => listWorkspaces(context.access));

export const createWorkspaceFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      slug: z.string().min(1).max(40),
      name: z.string().trim().min(1).max(80),
      kind: z.enum(WORKSPACE_KINDS),
      color: color.optional(),
      description: z.string().max(500).optional(),
    }),
  )
  .middleware([ownerOnly])
  .handler(({ context, data }) => createWorkspace(context.access, data));

export const updateWorkspaceFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().min(1),
      patch: z.object({
        name: z.string().trim().min(1).max(80).optional(),
        kind: z.enum(WORKSPACE_KINDS).optional(),
        color: color.optional(),
        description: z.string().max(500).optional(),
        status: lifecycle.optional(),
      }),
    }),
  )
  .middleware([ownerOnly])
  .handler(({ context, data }) => updateWorkspace(context.access, data.id, data.patch));

export const listContainersFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      workspace: z.string().optional(),
      kind: z.enum(CONTAINER_KINDS).optional(),
      status: lifecycle.optional(),
    }),
  )
  .middleware([ownerOnly])
  .handler(({ context, data }) => listContainers(context.access, data));

export const getContainerFn = createServerFn({ method: "GET" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(({ context, data }) => getContainer(context.access, data.id));

const containerFields = {
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).optional(),
  outcome: z.string().max(2000).optional(),
  deadlineAt: z.number().int().nullable().optional(),
};

export const createContainerFn = createServerFn({ method: "POST" })
  .validator(z.object({ workspace: z.string().min(1), kind: z.enum(CONTAINER_KINDS), ...containerFields }))
  .middleware([ownerOnly])
  .handler(({ context, data }) => createContainer(context.access, data));

export const updateContainerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id: z.string().min(1),
      patch: z.object({
        name: containerFields.name.optional(),
        description: containerFields.description,
        outcome: containerFields.outcome,
        deadlineAt: containerFields.deadlineAt,
        kind: z.enum(CONTAINER_KINDS).optional(),
        status: lifecycle.optional(),
      }),
    }),
  )
  .middleware([ownerOnly])
  .handler(({ context, data }) => updateContainer(context.access, data.id, data.patch));

export const acceptSuggestionFn = createServerFn({ method: "POST" })
  .validator(z.object({ noteId: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => toRow(await acceptSuggestion(context.access, data.noteId)));

export const instructNoteFn = createServerFn({ method: "POST" })
  .validator(z.object({ noteId: z.string().min(1), instruction: z.string().trim().min(1).max(MAX_INSTRUCTION_CHARS) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const result = await instructNote(context.access, data.noteId, data.instruction);
    return { ...result, note: toRow(result.note) };
  });

const rewriteInstruction = z.string().trim().min(1).max(MAX_REWRITE_INSTRUCTION_CHARS);

export const rewriteDraftFn = createServerFn({ method: "POST" })
  .validator(
    z.discriminatedUnion("target", [
      z.object({ target: z.literal("container"), fields: ContainerFields, instruction: rewriteInstruction }),
      z.object({
        target: z.literal("note"),
        fields: NoteFields.extend({ content: z.string().max(MAX_CONTENT_CHARS) }),
        instruction: rewriteInstruction,
      }),
    ]),
  )
  .middleware([ownerOnly])
  .handler(({ context, data }) => rewriteDraft(context.access, data));
