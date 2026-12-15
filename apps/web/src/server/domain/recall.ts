import { and, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { embed, rerank } from "../ai/embed.ts";
import { db } from "../db/client.ts";
import { links, notes, type Note } from "../db/schema.ts";
import type { Access } from "./access.ts";
import { containsPattern } from "./like.ts";
import { compileNoteFilter, type NoteFilter } from "./notes.ts";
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

/** FTS5 MATCH expression: each token quoted (so user text cannot inject syntax), joined with OR. */
function ftsMatch(tokens: string[]): string | null {
  const eligible = tokens.filter((t) => [...t].length >= TRIGRAM_MIN);
  if (eligible.length === 0) return null;
  return eligible.map((t) => `"${t.replace(/"/g, '""')}"`).join(" OR ");
}

async function keywordSearch(query: string, filter: SQL): Promise<string[]> {
  const tokens = tokenize(query);
  const match = ftsMatch(tokens);
  const ids: string[] = [];
  if (match) {
    const rows = await db().all<{ id: string }>(
      sql`SELECT ${notes.id} AS id FROM notes_fts JOIN ${notes} ON ${notes}.rowid = notes_fts.rowid
          WHERE notes_fts MATCH ${match} AND ${filter}
          ORDER BY bm25(notes_fts, 3.0, 1.0, 1.5) LIMIT ${CANDIDATES}`,
    );
    ids.push(...rows.map((r) => r.id));
  }
  // Trigrams cannot match one- or two-character terms (common in Korean); scan for those.
  const short = tokens.filter((t) => [...t].length < TRIGRAM_MIN);
  if (short.length > 0 && ids.length < CANDIDATES) {
    const likes = short.map((t) => {
      const pattern = containsPattern(t);
      return or(sql`${notes.title} LIKE ${pattern} ESCAPE '\\'`, sql`${notes.content} LIKE ${pattern} ESCAPE '\\'`)!;
    });
    const rows = await db()
      .select({ id: notes.id })
      .from(notes)
      .where(and(filter, ...likes))
      .orderBy(sql`${notes.updatedAt} DESC`)
      .limit(CANDIDATES - ids.length);
    for (const r of rows) if (!ids.includes(r.id)) ids.push(r.id);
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
    keywordSearch(query, filter.where),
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

  const candidates = await db()
    .select()
    .from(notes)
    .where(and(inArray(notes.id, [...fused.keys()]), filter.where));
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
