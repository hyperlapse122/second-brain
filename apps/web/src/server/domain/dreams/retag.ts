import { and, eq, isNull } from "drizzle-orm";
import { db } from "../../db/client.ts";
import { notes } from "../../db/schema.ts";
import { countHolders, MAX_RETAG_NOTES } from "./kinds.ts";
import type { NewDream } from "./proposals.ts";

const spellingKey = (tag: string) => tag.replace(/[-_\s]/g, "");

/**
 * Groups the workspace's tags that differ only in separators (`meeting-notes`, `meeting_notes`, `meetingnotes`) and
 * proposes rewriting each group to its most used spelling. A group that would rewrite too many notes is left alone.
 */
export async function detectRetags(workspaceId: string): Promise<NewDream[]> {
  const rows = await db()
    .select({ tags: notes.tags })
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt)));
  const groups = new Map<string, Map<string, number>>();
  for (const { tags } of rows) {
    for (const tag of tags) {
      const key = spellingKey(tag);
      if (!key) continue;
      const spellings = groups.get(key) ?? new Map<string, number>();
      spellings.set(tag, (spellings.get(tag) ?? 0) + 1);
      groups.set(key, spellings);
    }
  }
  const found: NewDream[] = [];
  for (const spellings of groups.values()) {
    if (spellings.size < 2) continue;
    const ranked = [...spellings].sort(([a, na], [b, nb]) => nb - na || a.length - b.length || a.localeCompare(b));
    const to = ranked[0]![0];
    const from = ranked.slice(1).map(([tag]) => tag).sort();
    if ((await countHolders(workspaceId, from)) > MAX_RETAG_NOTES) continue;
    found.push({
      workspaceId,
      key: `retag:${from.join(",")}|${to}`,
      change: { kind: "retag", from, to },
      reason: `같은 태그가 여러 표기로 갈라져 있어요: ${[...from, to].map((t) => `#${t}`).join(", ")}. 가장 많이 쓰는 #${to}로 합치자고 제안해요.`,
      basis: {},
    });
  }
  return found;
}
