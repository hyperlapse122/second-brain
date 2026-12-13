import { chat } from "@tanstack/ai";
import { and, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { fastModel, hasLlm } from "../ai/llm.ts";
import { db } from "../db/client.ts";
import { NOTE_KINDS, containers, links, notes, type Note } from "../db/schema.ts";
import { assertCanWrite, type Access } from "./access.ts";
import { parseIsoDate } from "./dates.ts";
import { invalid } from "./errors.ts";
import { loadNote, normalizeTags } from "./notes.ts";
import { searchVectors, upsertNoteVectors } from "./vectors.ts";

const DUPLICATE_THRESHOLD = 0.93;
const RELATED_THRESHOLD = 0.78;
const MAX_INFERRED_LINKS = 5;
const MAX_ATTEMPTS = 5;
const DISTILL_MIN_CHARS = 700;

const Classification = z.object({
  title: z.string().meta({ description: "A short, specific title in the note's own language, at most 80 characters." }),
  kind: z.enum(NOTE_KINDS).meta({ description: "What kind of memory this is." }),
  tags: z.array(z.string()).meta({ description: "Two to five lowercase topical tags without '#'." }),
  dueAt: z
    .string()
    .nullable()
    .meta({ description: "ISO 8601 datetime when the note states a deadline or scheduled time, else null." }),
  containerId: z
    .string()
    .nullable()
    .meta({ description: "Id of the listed project, area, or resource this note clearly belongs to, else null." }),
  summary: z
    .string()
    .meta({ description: "Layer 4 executive summary in two or three sentences, or an empty string for short notes." }),
  highlights: z
    .array(z.string())
    .meta({ description: "Layers 2-3: up to five verbatim key sentences from the note, or empty for short notes." }),
});

type Classification = z.infer<typeof Classification>;

async function classify(note: Note, nowIso: string): Promise<Classification> {
  const options = await db()
    .select({ id: containers.id, kind: containers.kind, name: containers.name, description: containers.description })
    .from(containers)
    .where(and(eq(containers.workspaceId, note.workspaceId), eq(containers.status, "active")))
    .limit(60);
  const long = note.content.length >= DISTILL_MIN_CHARS;
  const prompt = [
    `Current time: ${nowIso} (the owner lives in Asia/Seoul).`,
    "Classify this memory from a personal knowledge base organized with Tiago Forte's PARA method.",
    long
      ? "Also distill it with Progressive Summarization: highlights are the most important verbatim sentences, summary is the executive summary."
      : "It is short: return an empty summary and no highlights.",
    `Containers in this workspace (id | kind | name | description):\n${
      options.map((c) => `${c.id} | ${c.kind} | ${c.name} | ${c.description.slice(0, 120)}`).join("\n") || "(none)"
    }`,
    `Existing tags: ${note.tags.join(", ") || "(none)"}`,
    "<note>",
    note.title ? `Title: ${note.title}` : "",
    note.content.slice(0, 12_000),
    "</note>",
  ]
    .filter(Boolean)
    .join("\n\n");
  return chat({
    adapter: await fastModel(),
    threadId: `classify:${note.id}`,
    messages: [{ role: "user", content: prompt }],
    outputSchema: Classification,
  });
}

async function inferLinks(note: Note, vector: number[]): Promise<void> {
  const hits = (await searchVectors(vector, [note.workspaceId], 12)).filter(
    (h) => h.noteId !== note.id && h.score >= RELATED_THRESHOLD,
  );
  if (hits.length === 0) return;
  const live = await db()
    .select({ id: notes.id })
    .from(notes)
    .where(and(inArray(notes.id, hits.map((h) => h.noteId)), isNull(notes.deletedAt)));
  const liveIds = new Set(live.map((r) => r.id));
  const rows = hits
    .filter((h) => liveIds.has(h.noteId))
    .slice(0, MAX_INFERRED_LINKS)
    .map((h) => ({
      sourceId: note.id,
      targetId: h.noteId,
      type: h.score >= DUPLICATE_THRESHOLD ? ("duplicate_of" as const) : ("relates_to" as const),
      provenance: "inferred" as const,
      weight: h.score,
    }));
  if (rows.length === 0) return;
  await db()
    .insert(links)
    .values(rows)
    .onConflictDoUpdate({
      target: [links.sourceId, links.targetId, links.type],
      set: { weight: sql`excluded.weight` },
      where: sql`${links.provenance} = 'inferred'`,
    });
}

export async function enrichNote(noteId: string, { force = false }: { force?: boolean } = {}): Promise<void> {
  const note = await db().select().from(notes).where(eq(notes.id, noteId)).get();
  if (!note || note.deletedAt || (note.enrichState === "done" && !force)) return;
  try {
    const changes: Partial<Note> = {};
    if (hasLlm()) {
      const c = await classify(note, new Date().toISOString());
      if (!note.title) changes.title = c.title.slice(0, 200);
      if (note.kind === "note") changes.kind = c.kind;
      changes.tags = normalizeTags([...note.tags, ...c.tags]);
      if (note.dueAt === null && c.dueAt) changes.dueAt = parseIsoDate(c.dueAt);
      if (note.content.length >= DISTILL_MIN_CHARS && (force || !note.summary)) {
        changes.summary = c.summary;
        changes.highlights = c.highlights.slice(0, 5);
      }
      if (note.containerId === null && c.containerId) changes.suggestedContainerId = c.containerId;
    }
    const merged: Note = { ...note, ...changes };
    const { first, count } = await upsertNoteVectors(merged);
    await inferLinks(merged, first);
    await db()
      .update(notes)
      .set({ ...changes, vectorCount: count, enrichState: "done" })
      .where(and(eq(notes.id, note.id), eq(notes.version, note.version)));
  } catch (error) {
    const attempts = note.enrichAttempts + 1;
    await db()
      .update(notes)
      .set({ enrichAttempts: attempts, enrichState: attempts >= MAX_ATTEMPTS ? "failed" : "pending" })
      .where(eq(notes.id, note.id));
    throw error;
  }
}

export async function enrichPending(limit = 20): Promise<number> {
  const pending = await db()
    .select({ id: notes.id })
    .from(notes)
    .where(
      and(
        eq(notes.enrichState, "pending"),
        isNull(notes.deletedAt),
        lt(notes.updatedAt, Date.now() - 60_000),
        ne(notes.enrichAttempts, MAX_ATTEMPTS),
      ),
    )
    .limit(limit);
  let done = 0;
  for (const { id } of pending) {
    try {
      await enrichNote(id);
      done++;
    } catch (error) {
      console.error("enrich retry failed", id, error);
    }
  }
  return done;
}

export async function redistillNote(access: Access, id: string): Promise<Note> {
  assertCanWrite(access);
  const note = await loadNote(access, id);
  if (note.deletedAt) throw invalid("Restore the note from the trash first");
  if (!hasLlm()) throw invalid("Distillation needs an LLM key, which this deployment has not configured");
  await enrichNote(id, { force: true });
  return loadNote(access, id);
}
