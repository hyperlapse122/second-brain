import { and, eq, isNull, notInArray } from "drizzle-orm";
import { UNTRUSTED_NOTE_SOURCES } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { queriesLeft } from "../../db/query-budget.ts";
import { notes } from "../../db/schema.ts";
import { countHolders, MAX_RETAG_NOTES } from "./kinds.ts";
import { dreamKeys, insertDream, QUERY_RESERVE, recurringKey } from "./proposals.ts";

const spellingKey = (tag: string) => tag.replace(/[-_\s]/g, "");

/**
 * Groups the workspace's tags that differ only in separators (`meeting-notes`, `meeting_notes`, `meetingnotes`) and
 * proposes rewriting each group to its most used spelling. A group that would rewrite too many notes is left alone,
 * and so are the notes a sync owns: it resets their tags. A spelling that came back after its
 * proposal was applied is proposed again. Stops early when the run's D1 query budget runs low; the next run proposes
 * the rest. Returns how many proposals it stored.
 */
export async function runRetags(workspaceId: string): Promise<number> {
  if (queriesLeft() < QUERY_RESERVE) return 0;
  const rows = await db()
    .select({ tags: notes.tags })
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt), notInArray(notes.source, [...UNTRUSTED_NOTE_SOURCES])));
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
  const known = await dreamKeys(workspaceId);
  let created = 0;
  for (const spellings of groups.values()) {
    if (queriesLeft() < QUERY_RESERVE) break;
    if (spellings.size < 2) continue;
    const ranked = [...spellings].sort(([a, na], [b, nb]) => nb - na || a.length - b.length || a.localeCompare(b));
    const to = ranked[0]![0];
    const from = ranked.slice(1).map(([tag]) => tag).sort();
    const key = recurringKey(known, `retag:${from.join(",")}|${to}`);
    if (key === null || (await countHolders(workspaceId, from)) > MAX_RETAG_NOTES) continue;
    const stored = await insertDream({
      workspaceId,
      key,
      change: { kind: "retag", from, to },
      reason: `같은 태그가 여러 표기로 갈라져 있어요: ${[...from, to].map((t) => `#${t}`).join(", ")}. 가장 많이 쓰는 #${to}로 합치자고 제안해요.`,
      basis: {},
    });
    if (stored) created++;
  }
  return created;
}
