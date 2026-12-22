import { and, eq, isNull, notInArray } from "drizzle-orm";
import { isDreamInProgress, UNTRUSTED_NOTE_SOURCES } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { queriesLeft } from "../../db/query-budget.ts";
import { notes } from "../../db/schema.ts";
import type { Access } from "../access.ts";
import { MAX_RETAG_NOTES } from "./kinds.ts";
import { insertDream, QUERY_RESERVE, recurringKey, resolveDream, retagDreams, staleIfPending, type RetagDream } from "./proposals.ts";

const spellingKey = (tag: string) => tag.replace(/[-_\s]/g, "");

/** Left for the container rules and the pairs that follow in the same run. */
const LATER_PHASES = 200;
/** The most queries one note write makes: a batch of 4, and 3 more when it conflicts. */
const QUERIES_PER_NOTE = 7;

type Spellings = Map<string, number>;

/** How many notes hold each spelling, by what the spellings share. */
function spellingGroups(rows: ReadonlyArray<{ tags: string[] }>): Map<string, Spellings> {
  const groups = new Map<string, Spellings>();
  for (const { tags } of rows) {
    for (const tag of tags) {
      const key = spellingKey(tag);
      if (!key) continue;
      const spellings: Spellings = groups.get(key) ?? new Map();
      spellings.set(tag, (spellings.get(tag) ?? 0) + 1);
      groups.set(key, spellings);
    }
  }
  return groups;
}

const mostUsed = (spellings: Spellings): string => [...spellings].sort(([a, na], [b, nb]) => nb - na || a.length - b.length || a.localeCompare(b))[0]![0];

type Decision = { kind: "none" } | { kind: "chosen"; to: string } | { kind: "leave" };

/**
 * What the latest decision on a group of spellings says. An applied unification fixes its spelling, so two spellings
 * never take turns. A reverted or dismissed one leaves the group alone, whichever direction or spellings it named.
 */
function decisionOn(history: readonly RetagDream[]): Decision {
  if (history.some((dream) => isDreamInProgress(dream.status))) return { kind: "leave" };
  const last = history
    .filter((dream) => dream.status !== "pending")
    .sort((a, b) => (a.resolvedAt ?? 0) - (b.resolvedAt ?? 0) || Number(a.status !== "applied") - Number(b.status !== "applied"))
    .at(-1);
  if (!last) return { kind: "none" };
  return last.status === "applied" ? { kind: "chosen", to: last.change.to } : { kind: "leave" };
}

export interface RetagRun {
  applied: number;
  /** The query budget left a group for the next run. */
  cutShort: boolean;
}

/**
 * Unifies the workspace's tags that differ only in separators (`meeting-notes`, `meeting_notes`, `meetingnotes`), each
 * group to the spelling chosen before or else its most used one. It needs no approval: each unification is stored as a
 * proposal and applied at once, so the owner can revert it. A group that would rewrite too many notes is left alone,
 * and so are the notes a sync owns: it resets their tags. One that fails stays pending for the next run.
 */
export async function runRetags(access: Access, workspaceId: string): Promise<RetagRun> {
  const run: RetagRun = { applied: 0, cutShort: false };
  if (queriesLeft() < QUERY_RESERVE) return { ...run, cutShort: true };
  const rows = await db()
    .select({ tags: notes.tags })
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt), notInArray(notes.source, [...UNTRUSTED_NOTE_SOURCES])));
  const dreams = await retagDreams(workspaceId);
  const known = new Map(dreams.map((dream) => [dream.key, dream.status]));
  for (const [group, spellings] of spellingGroups(rows)) {
    if (spellings.size < 2) continue;
    const history = dreams.filter((dream) => spellingKey(dream.change.to) === group);
    const decision = decisionOn(history);
    if (decision.kind === "leave") continue;
    const to = decision.kind === "chosen" ? decision.to : mostUsed(spellings);
    const from = [...spellings.keys()].filter((tag) => tag !== to).sort();
    const holders = rows.filter(({ tags }) => tags.some((tag) => from.includes(tag))).length;
    if (holders > MAX_RETAG_NOTES) continue;
    if (queriesLeft() < LATER_PHASES + QUERY_RESERVE + QUERIES_PER_NOTE * holders) {
      run.cutShort = true;
      continue;
    }
    const waiting = history.filter((dream) => dream.status === "pending");
    const same = waiting.find((dream) => dream.change.to === to && dream.change.from.join() === from.join());
    for (const other of waiting) if (other !== same) await staleIfPending(other.id);
    const id = same?.id ?? (await storeRetag(workspaceId, known, from, to, decision.kind === "chosen"));
    if (id && (await applied(access, id))) run.applied++;
  }
  return run;
}

async function storeRetag(workspaceId: string, known: Parameters<typeof recurringKey>[0], from: string[], to: string, chosen: boolean): Promise<string | undefined> {
  const key = recurringKey(known, `retag:${from.join(",")}|${to}`);
  if (key === null) return undefined;
  return insertDream({
    workspaceId,
    key,
    change: { kind: "retag", from, to },
    reason: `같은 태그가 여러 표기로 갈라져 있었어요: ${[...from, to].map((t) => `#${t}`).join(", ")}. ${chosen ? "전에 정한" : "가장 많이 쓰는"} 표기인 #${to}로 통일해요.`,
    basis: {},
  });
}

async function applied(access: Access, id: string): Promise<boolean> {
  try {
    return (await resolveDream(access, id, "apply")).status === "applied";
  } catch (error) {
    console.error("tag unification failed; a later run tries it again", id, error);
    return false;
  }
}
