import { env } from "cloudflare:workers";
import type { Note } from "../db/schema.ts";
import { chunkText, embed } from "../ai/embed.ts";

export interface VectorHit {
  noteId: string;
  score: number;
}

const vectorId = (noteId: string, chunk: number) => `${noteId}:${chunk}`;

function noteText(note: Pick<Note, "title" | "content" | "summary">, extra: readonly string[]): string {
  return [note.title, note.summary, note.content, ...extra].filter(Boolean).join("\n\n");
}

/** `extra` is text recall should also find the note by, such as the pages ingest read for it. */
export async function upsertNoteVectors(note: Note, extra: readonly string[] = []): Promise<{ first: number[]; count: number }> {
  const chunks = chunkText(noteText(note, extra));
  const vectors = await embed(chunks);
  await env.VECTORIZE.upsert(
    vectors.map((values, i) => ({
      id: vectorId(note.id, i),
      values,
      metadata: { workspace_id: note.workspaceId, note_id: note.id, kind: note.kind },
    })),
  );
  if (note.vectorCount > chunks.length) {
    await env.VECTORIZE.deleteByIds(
      Array.from({ length: note.vectorCount - chunks.length }, (_, i) => vectorId(note.id, chunks.length + i)),
    );
  }
  return { first: vectors[0] ?? [], count: chunks.length };
}

export async function deleteNoteVectors(noteId: string, count: number): Promise<void> {
  if (count <= 0) return;
  await env.VECTORIZE.deleteByIds(Array.from({ length: count }, (_, i) => vectorId(noteId, i)));
}

export async function searchVectors(values: number[], workspaceIds: string[], topK = 40): Promise<VectorHit[]> {
  if (workspaceIds.length === 0 || values.length === 0) return [];
  const filter =
    workspaceIds.length === 1 ? { workspace_id: workspaceIds[0]! } : { workspace_id: { $in: workspaceIds } };
  const result = await env.VECTORIZE.query(values, { topK: Math.min(topK, 50), filter, returnMetadata: "indexed" });
  const best = new Map<string, number>();
  for (const match of result.matches) {
    const noteId = String(match.metadata?.note_id ?? match.id.split(":")[0]);
    best.set(noteId, Math.max(best.get(noteId) ?? -1, match.score));
  }
  return [...best].map(([noteId, score]) => ({ noteId, score })).sort((a, b) => b.score - a.score);
}
