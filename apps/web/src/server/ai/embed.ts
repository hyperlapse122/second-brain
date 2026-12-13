import { env } from "cloudflare:workers";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const RERANK_MODEL = "@cf/baai/bge-reranker-base";

const CHUNK_CHARS = 1500;
const CHUNK_OVERLAP = 200;
const MAX_CHUNKS = 16;

export function chunkText(text: string): string[] {
  const clean = text.trim();
  if (clean.length <= CHUNK_CHARS) return [clean];
  const chunks: string[] = [];
  for (let start = 0; start < clean.length && chunks.length < MAX_CHUNKS; start += CHUNK_CHARS - CHUNK_OVERLAP) {
    chunks.push(clean.slice(start, start + CHUNK_CHARS));
  }
  return chunks;
}

export async function embed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const result = (await env.AI.run(EMBEDDING_MODEL, { text: texts })) as { data?: number[][] };
  if (!result.data || result.data.length !== texts.length) throw new Error("Embedding response had an unexpected shape");
  return result.data;
}

export async function rerank(query: string, contexts: string[]): Promise<Array<{ index: number; score: number }>> {
  if (contexts.length === 0) return [];
  // The generated input type omits `query`, which the model requires.
  const input = { query, contexts: contexts.map((text) => ({ text: text.slice(0, 2000) })) } as Ai_Cf_Baai_Bge_Reranker_Base_Input;
  const result = (await env.AI.run(RERANK_MODEL, input)) as { response?: Array<{ id: number; score: number }> };
  return (result.response ?? [])
    .map((r) => ({ index: r.id, score: 1 / (1 + Math.exp(-r.score)) }))
    .sort((a, b) => b.score - a.score);
}
