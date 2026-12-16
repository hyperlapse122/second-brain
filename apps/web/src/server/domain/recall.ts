import { and, desc, inArray, isNull, or } from "drizzle-orm";
import { embed, rerank } from "../ai/embed.ts";
import { db } from "../db/client.ts";
import { links, notes, type Note } from "../db/schema.ts";
import type { Access } from "./access.ts";
import { compileNoteFilter, type CompiledFilter, type NoteFilter } from "./notes.ts";
import { searchVectors } from "./vectors.ts";

export interface RecallInput extends Omit<NoteFilter, "dueOnly"> {
  query: string;
  limit?: number;
  includeDeprecated?: boolean;
}

export interface RecallHit {
  note: Note;
  score: number;
  matchedBy: Array<"semantic" | "keyword">;
  related: Array<Pick<Note, "id" | "title">>;
}

export interface RecallResult {
  hits: RecallHit[];
  semantic: boolean;
}

const RRF_K = 60;
const CANDIDATES = 40;
const TRIGRAM_MIN = 3;

function tokenize(query: string): string[] {
  return [...new Set(query.toLowerCase().split(/[\s,.;:!?()"'`[\]{}<>]+/u).filter(Boolean))].slice(0, 12);
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  for (;;) {
    const index = haystack.indexOf(needle, from);
    if (index === -1) return count;
    count++;
    from = index + needle.length;
  }
}

function keywordScore(row: { title: string; content: string; summary: string }, tokens: readonly string[]): number {
  const title = row.title.toLowerCase();
  const content = row.content.toLowerCase();
  const summary = row.summary.toLowerCase();
  return tokens.reduce(
    (score, token) => score + 3 * countOccurrences(title, token) + 1.5 * countOccurrences(summary, token) + countOccurrences(content, token),
    0,
  );
}

async function keywordSearch(query: string, filter: CompiledFilter): Promise<string[]> {
  const tokens = tokenize(query);
  const rows = await db()
    .select({ id: notes.id, title: notes.title, content: notes.content, summary: notes.summary, updatedAt: notes.updatedAt, tags: notes.tags })
    .from(notes)
    .where(filter.where)
    .orderBy(desc(notes.updatedAt));
  const eligible = filter.tag ? rows.filter((row) => row.tags.includes(filter.tag!)) : rows;
  const ids: string[] = [];
  const long = tokens.filter((t) => [...t].length >= TRIGRAM_MIN);
  if (long.length > 0) {
    const scored = eligible
      .map((row) => ({ row, score: keywordScore(row, long) }))
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || b.row.updatedAt - a.row.updatedAt)
      .slice(0, CANDIDATES);
    ids.push(...scored.map((entry) => entry.row.id));
  }
  const short = tokens.filter((t) => [...t].length < TRIGRAM_MIN);
  if (short.length > 0 && ids.length < CANDIDATES) {
    const matched = eligible.filter((row) => {
      const text = `${row.title.toLowerCase()}\n${row.content.toLowerCase()}\n${row.summary.toLowerCase()}`;
      return short.every((token) => text.includes(token));
    });
    for (const row of matched) {
      if (ids.length >= CANDIDATES) break;
      if (!ids.includes(row.id)) ids.push(row.id);
    }
  }
  return ids;
}

async function semanticSearch(query: string, scope: string[]): Promise<string[] | null> {
  try {
    const [vector] = await embed([query]);
    if (!vector) return null;
    return (await searchVectors(vector, scope, CANDIDATES)).map((h) => h.noteId);
  } catch (error) {
    console.error("semantic search unavailable", error);
    return null;
  }
}

export async function recall(access: Access, { query: rawQuery, limit: rawLimit, includeDeprecated, ...filterInput }: RecallInput): Promise<RecallResult> {
  const query = rawQuery.trim();
  const limit = Math.min(Math.max(rawLimit ?? 8, 1), 30);
  const filter = query ? await compileNoteFilter(access, filterInput) : null;
  if (!filter) return { hits: [], semantic: true };

  const [semantic, keyword] = await Promise.all([
    semanticSearch(query, filter.workspaceIds),
    keywordSearch(query, filter),
  ]);
  const fused = new Map<string, { rrf: number; matchedBy: Set<"semantic" | "keyword"> }>();
  const add = (ids: string[], source: "semantic" | "keyword") =>
    ids.forEach((id, rank) => {
      const entry = fused.get(id) ?? { rrf: 0, matchedBy: new Set() };
      entry.rrf += 1 / (RRF_K + rank + 1);
      entry.matchedBy.add(source);
      fused.set(id, entry);
    });
  add(semantic ?? [], "semantic");
  add(keyword, "keyword");
  if (fused.size === 0) return { hits: [], semantic: semantic !== null };

  const candidates = (
    await db()
      .select()
      .from(notes)
      .where(and(inArray(notes.id, [...fused.keys()]), filter.where))
  ).filter((note) => !filter.tag || note.tags.includes(filter.tag));
  const maxRrf = Math.max(...candidates.map((n) => fused.get(n.id)!.rrf), Number.EPSILON);

  let rerankScores = new Map<string, number>();
  try {
    const top = candidates.sort((a, b) => fused.get(b.id)!.rrf - fused.get(a.id)!.rrf).slice(0, 24);
    const ranked = await rerank(
      query,
      top.map((n) => [n.title, n.summary || n.content].filter(Boolean).join("\n")),
    );
    rerankScores = new Map(ranked.map((r) => [top[r.index]!.id, r.score]));
  } catch (error) {
    console.error("rerank unavailable", error);
  }

  const now = Date.now();
  const scored = candidates.map((note) => {
    const base = fused.get(note.id)!.rrf / maxRrf;
    const cross = rerankScores.get(note.id);
    let score = cross === undefined ? base * 0.6 : 0.65 * cross + 0.35 * base;
    if (note.status === "deprecated") score *= 0.5;
    if (note.status === "draft") score *= 0.85;
    if (note.pinned) score *= 1.15;
    const ageDays = (now - note.updatedAt) / 86_400_000;
    score *= 1 + 0.1 * Math.exp(-ageDays / 30);
    return { note, score, matchedBy: [...fused.get(note.id)!.matchedBy] };
  });
  const top = scored
    .filter((s) => includeDeprecated || filterInput.status === "deprecated" || s.note.status !== "deprecated" || s.score > 0.4)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  const related = await relatedTitles(
    top.map((t) => t.note.id),
    filter.workspaceIds,
  );
  return {
    hits: top.map((t) => ({ ...t, related: related.get(t.note.id) ?? [] })),
    semantic: semantic !== null,
  };
}

async function relatedTitles(ids: string[], scope: string[]): Promise<Map<string, Array<Pick<Note, "id" | "title">>>> {
  const out = new Map<string, Array<Pick<Note, "id" | "title">>>();
  if (ids.length === 0) return out;
  const edges = await db()
    .select()
    .from(links)
    .where(or(inArray(links.sourceId, ids), inArray(links.targetId, ids)));
  const otherIds = [...new Set(edges.flatMap((e) => [e.sourceId, e.targetId]))].filter((id) => !ids.includes(id));
  const others = otherIds.length
    ? await db()
        .select({ id: notes.id, title: notes.title })
        .from(notes)
        .where(and(inArray(notes.id, otherIds), inArray(notes.workspaceId, scope), isNull(notes.deletedAt)))
    : [];
  const byId = new Map(others.map((o) => [o.id, o]));
  for (const e of edges) {
    for (const [self, other] of [
      [e.sourceId, e.targetId],
      [e.targetId, e.sourceId],
    ] as const) {
      const o = byId.get(other);
      if (ids.includes(self) && o) out.set(self, [...(out.get(self) ?? []), o].slice(0, 3));
    }
  }
  return out;
}
