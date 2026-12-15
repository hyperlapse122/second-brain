import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { LINK_TYPES, NOTE_KINDS, NOTE_STATUSES } from "../db/schema.ts";
import type { Access } from "../domain/access.ts";
import { DomainError } from "../domain/errors.ts";
import { noteHistory, undoNote } from "../domain/history.ts";
import { linkNotes, unlinkNotes } from "../domain/links.ts";
import { findNotesForMention } from "../domain/mention.ts";
import {
  MAX_CONTENT_CHARS,
  TRANSITION_ACTIONS,
  captureNote,
  getNoteDetail,
  listNotes,
  loadNote,
  moveNote,
  restoreNote,
  transitionNote,
  trashNote,
  updateNote,
} from "../domain/notes.ts";
import { reconcileNote } from "../domain/rewrite.ts";
import { MAX_RECONCILE_CHARS } from "../../shared/limits.ts";
import { noteRefIds } from "../../shared/mention-links.ts";
import { ownerOnly } from "./middleware.ts";
import { toRow } from "./rows.ts";

const id = z.string().min(1).max(64);
const tags = z.array(z.string().max(64)).max(32);
const content = z.string().min(1).max(MAX_CONTENT_CHARS);

export const listNotesFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      workspace: z.string().optional(),
      container: z.string().optional(),
      kind: z.enum(NOTE_KINDS).optional(),
      status: z.enum(NOTE_STATUSES).optional(),
      tag: z.string().max(64).optional(),
      trashed: z.boolean().optional(),
      dueOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await listNotes(context.access, data)).map(toRow));

export const listMentionNotesFn = createServerFn({ method: "GET" })
  .validator(z.object({ query: z.string().max(40), workspace: z.string().optional() }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await findNotesForMention(context.access, data.query, { workspace: data.workspace })).map(toRow));

export const getNoteFn = createServerFn({ method: "GET" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(({ context, data }) => getNoteDetail(context.access, data.id));

/**
 * A `[title](/notes/<id>)` link in a body that the dashboard wrote becomes a `relates_to` link from this note. The MCP
 * tools do not do this, and taking a link out of the body never unlinks. A mentioned note that is gone is skipped.
 */
async function linkMentionedNotes(access: Access, sourceId: string, content: string, alreadyMentioned: readonly string[] = []) {
  const targets = noteRefIds(content).filter((id) => id !== sourceId && !alreadyMentioned.includes(id));
  await Promise.all(
    targets.map((targetId) =>
      linkNotes(access, sourceId, targetId, "relates_to", "", { keepExisting: true }).catch((error: unknown) => {
        if (!(error instanceof DomainError && error.code === "not_found")) throw error;
      }),
    ),
  );
}

export const captureNoteFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      content,
      title: z.string().max(200).optional(),
      workspace: z.string().optional(),
      container: z.string().optional(),
      kind: z.enum(NOTE_KINDS).optional(),
      tags: tags.optional(),
      dueAt: z.number().int().nullable().optional(),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const note = await captureNote(context.access, { ...data, source: "web" });
    await linkMentionedNotes(context.access, note.id, note.content);
    return toRow(note);
  });

export const updateNoteFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id,
      patch: z.object({
        title: z.string().max(200).optional(),
        content: content.optional(),
        kind: z.enum(NOTE_KINDS).optional(),
        status: z.enum(NOTE_STATUSES).optional(),
        tags: tags.optional(),
        dueAt: z.number().int().nullable().optional(),
        doneAt: z.number().int().nullable().optional(),
        pinned: z.boolean().optional(),
        summary: z.string().max(5000).optional(),
        highlights: z.array(z.string().max(2000)).max(50).optional(),
      }),
      expectedVersion: z.number().int().min(1).optional(),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const before = data.patch.content === undefined ? null : await loadNote(context.access, data.id);
    const note = await updateNote(context.access, data.id, data.patch, data.expectedVersion);
    if (before) await linkMentionedNotes(context.access, note.id, note.content, noteRefIds(before.content));
    return toRow(note);
  });

export const reconcileNoteFn = createServerFn({ method: "POST" })
  .validator(z.object({ id, text: z.string().min(1).max(MAX_RECONCILE_CHARS) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { note, changed } = await reconcileNote(context.access, data.id, data.text);
    return { note: toRow(note), changed };
  });

export const moveNoteFn = createServerFn({ method: "POST" })
  .validator(z.object({ id, workspace: z.string().optional(), container: z.string().nullable().optional() }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) =>
    toRow(await moveNote(context.access, data.id, { workspace: data.workspace, container: data.container })),
  );

export const resolveNoteFn = createServerFn({ method: "POST" })
  .validator(z.object({ id, action: z.enum(TRANSITION_ACTIONS), dueAt: z.number().int().optional() }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => toRow(await transitionNote(context.access, data.id, data.action, data.dueAt)));

export const trashNoteFn = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => toRow(await trashNote(context.access, data.id)));

export const restoreNoteFn = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => toRow(await restoreNote(context.access, data.id)));

export const undoNoteFn = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { note, undid } = await undoNote(context.access, data.id);
    return { note: toRow(note), undid };
  });

export const noteHistoryFn = createServerFn({ method: "GET" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { versions, events } = await noteHistory(context.access, data.id);
    return {
      versions: versions.map(({ content, ...v }) => ({ ...v, contentLength: content.length })),
      events: events.map(({ detail: _detail, ...e }) => e),
    };
  });

export const linkNotesFn = createServerFn({ method: "POST" })
  .validator(z.object({ sourceId: id, targetId: id, type: z.enum(LINK_TYPES) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await linkNotes(context.access, data.sourceId, data.targetId, data.type);
    return { ok: true as const };
  });

export const unlinkNotesFn = createServerFn({ method: "POST" })
  .validator(z.object({ sourceId: id, targetId: id, type: z.enum(LINK_TYPES).optional() }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => ({ removed: await unlinkNotes(context.access, data.sourceId, data.targetId, data.type) }));
