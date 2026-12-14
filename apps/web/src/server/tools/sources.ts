import { asc, eq, sql } from "drizzle-orm";
import type { SourceVia } from "../../shared/enums.ts";
import { db } from "../db/client.ts";
import { noteSources } from "../db/schema.ts";

export interface CollectedSource {
  ref: string;
  via: SourceVia;
  url: string | null;
  title: string;
  content: string;
}

const MAX_SOURCES = 8;

/** Replaces the note's sources with this run's, so a re-run converges instead of piling up stale pages. */
export async function replaceNoteSources(noteId: string, sources: readonly CollectedSource[]): Promise<void> {
  const unique = [...new Map(sources.map((s) => [s.ref, s])).values()].slice(0, MAX_SOURCES);
  await db().batch([
    db().delete(noteSources).where(eq(noteSources.noteId, noteId)),
    ...unique.map((s) => db().insert(noteSources).values({ noteId, ...s })),
  ]);
}

const EXCERPT_CHARS = 1_500;

export interface NoteSourceSummary {
  ref: string;
  via: SourceVia;
  url: string | null;
  title: string;
  excerpt: string;
  fetchedAt: number;
}

export function listNoteSources(noteId: string): Promise<NoteSourceSummary[]> {
  return db()
    .select({
      ref: noteSources.ref,
      via: noteSources.via,
      url: noteSources.url,
      title: noteSources.title,
      excerpt: sql<string>`substr(${noteSources.content}, 1, ${EXCERPT_CHARS})`,
      fetchedAt: noteSources.fetchedAt,
    })
    .from(noteSources)
    .where(eq(noteSources.noteId, noteId))
    .orderBy(asc(noteSources.fetchedAt));
}
