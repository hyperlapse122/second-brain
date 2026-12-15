import { z } from "zod";
import { blocksToMarkdown, pageTitle, type NotionBlock } from "./notion-blocks.ts";
import { itemsAndRemovals, QUERIES } from "./query-cost.ts";
import { MAX_ITEMS_PER_RUN, timeoutSignal, type Provider } from "./types.ts";

const API = "https://api.notion.com/v1";
const SEARCH_PAGES = 5;
const BLOCK_REQUESTS_PER_PAGE = 6;
const MAX_REMOVALS_PER_RUN = 10;

interface NotionPage {
  id: string;
  url: string;
  last_edited_time: string;
  created_time: string;
  archived?: boolean;
  in_trash?: boolean;
  properties?: Record<string, { type: string; title?: { plain_text: string }[] }>;
}

async function call<T>(token: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method: body ? "POST" : "GET",
    signal: timeoutSignal(),
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": "2022-06-28", "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.status === 429) throw new Error("Notion rate limit hit; the next run retries");
  if (!response.ok) throw new Error(`Notion answered ${response.status}${response.status === 401 ? " (check the integration token)" : ""}`);
  return response.json() as Promise<T>;
}

/** Search is not a complete inventory, so a page missing from it is only gone if Notion says so directly. */
async function pageGone(token: string, id: string): Promise<boolean> {
  const response = await fetch(`${API}/pages/${id}`, {
    signal: timeoutSignal(),
    headers: { Authorization: `Bearer ${token}`, "Notion-Version": "2022-06-28" },
  });
  if (response.status === 404) return true;
  if (!response.ok) return false;
  const page = (await response.json()) as NotionPage;
  return Boolean(page.archived || page.in_trash);
}

async function fetchBlocks(token: string, id: string, budget: { left: number }, depth = 0): Promise<NotionBlock[]> {
  if (budget.left <= 0) return [];
  budget.left--;
  const { results } = await call<{ results: NotionBlock[] }>(token, `/blocks/${id}/children?page_size=100`);
  if (depth < 2) {
    for (const block of results) {
      if (block.has_children && block.type !== "child_page" && block.type !== "child_database") {
        block.children = await fetchBlocks(token, (block as unknown as { id: string }).id, budget, depth + 1);
      }
    }
  }
  return results;
}

export const provider: Provider = {
  // `Mirror.all`, then the capped items and removals.
  maxQueries: QUERIES.read + itemsAndRemovals(MAX_REMOVALS_PER_RUN),

  parseConfig: (raw) => z.object({}).passthrough().parse(raw ?? {}),

  async validate(token) {
    const me = await call<{ name?: string; bot?: { workspace_name?: string } }>(token, "/users/me");
    return { label: me.bot?.workspace_name || me.name || "Notion" };
  },

  async sync({ secret, mirror, now }) {
    const seen = new Map<string, NotionPage>();
    let cursor: string | undefined;
    let complete = false;
    for (let i = 0; i < SEARCH_PAGES; i++) {
      const page = await call<{ results: NotionPage[]; has_more: boolean; next_cursor: string | null }>(secret, "/search", {
        filter: { property: "object", value: "page" },
        sort: { timestamp: "last_edited_time", direction: "descending" },
        page_size: 100,
        start_cursor: cursor,
      });
      for (const p of page.results) if (!p.archived && !p.in_trash) seen.set(p.id, p);
      if (!page.has_more || !page.next_cursor) {
        complete = true;
        break;
      }
      cursor = page.next_cursor;
    }

    const known = await mirror.all();
    let created = 0;
    let updated = 0;
    let removed = 0;
    let written = 0;
    for (const page of seen.values()) {
      if (written >= MAX_ITEMS_PER_RUN) break;
      if (known.get(page.id)?.version === page.last_edited_time) continue;
      const blocks = await fetchBlocks(secret, page.id, { left: BLOCK_REQUESTS_PER_PAGE });
      const title = pageTitle(page.properties) || "Untitled";
      const result = await mirror.upsert(
        {
          externalId: page.id,
          version: page.last_edited_time,
          title,
          content: blocksToMarkdown(blocks) || title,
          externalUrl: page.url,
          tags: ["notion"],
          createdAt: Math.min(Date.parse(page.created_time), now),
        },
        now,
      );
      // A tombstone costs queries too, so it counts toward the cap like a write.
      written++;
      if (result === "created") created++;
      else if (result === "updated") updated++;
    }
    if (complete && seen.size > 0) {
      for (const [externalId] of known) {
        if (removed >= MAX_REMOVALS_PER_RUN) break;
        if (seen.has(externalId) || !(await pageGone(secret, externalId))) continue;
        if (await mirror.remove(externalId)) removed++;
      }
    }
    return { cursor: { syncedAt: now, pages: seen.size, complete }, created, updated, removed };
  },
};
