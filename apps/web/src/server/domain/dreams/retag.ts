import { and, eq, isNull, notInArray } from "drizzle-orm";
import { isDreamInProgress, UNTRUSTED_NOTE_SOURCES } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { queriesLeft } from "../../db/query-budget.ts";
import { notes } from "../../db/schema.ts";
import type { Access } from "../access.ts";
import { MAX_RETAG_NOTES } from "./kinds.ts";
import { insertDream, QUERY_RESERVE, recurringKey, resolveDream, retagDreams, staleIfPending, type RetagDream } from "./proposals.ts";

const spellingKey = (tag: string) => tag.replace(/[-_\s]/g, "");

const QUERIES_FOR_LATER_PHASES = 200;
const MAX_QUERIES_PER_NOTE_WRITE = 7;

type Spellings = Map<string, number>;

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

function decisionOn(history: readonly RetagDream[]): Decision {
  if (history.some((dream) => isDreamInProgress(dream.status))) return { kind: "leave" };
  const last = history
    .filter((dream) => dream.status !== "pending")
    .map((dream) => ({ to: dream.change.to, accepted: dream.status === "applied" && dream.revertRequestedAt === null, at: Math.max(dream.resolvedAt ?? 0, dream.revertRequestedAt ?? 0) }))
    .sort((a, b) => a.at - b.at || Number(b.accepted) - Number(a.accepted))
    .at(-1);
  if (!last) return { kind: "none" };
  return last.accepted ? { kind: "chosen", to: last.to } : { kind: "leave" };
}

export interface RetagRun {
  applied: number;
  budgetCutShort: boolean;
}

export async function runRetags(access: Access, workspaceId: string): Promise<RetagRun> {
  const run: RetagRun = { applied: 0, budgetCutShort: false };
  if (queriesLeft() < QUERY_RESERVE) return { ...run, budgetCutShort: true };
  const rows = await db()
    .select({ tags: notes.tags })
    .from(notes)
    .where(and(eq(notes.workspaceId, workspaceId), isNull(notes.deletedAt), notInArray(notes.source, [...UNTRUSTED_NOTE_SOURCES])));
  const dreams = await retagDreams(workspaceId);
  for (const [group, spellings] of spellingGroups(rows)) {
    if (spellings.size < 2) continue;
    const inGroup = (dream: RetagDream) => spellingKey(dream.change.to) === group;
    const decision = decisionOn(dreams.filter(inGroup));
    if (decision.kind === "leave") continue;
    const to = decision.kind === "chosen" ? decision.to : mostUsed(spellings);
    const from = [...spellings.keys()].filter((tag) => tag !== to).sort();
    const holders = rows.filter(({ tags }) => tags.some((tag) => from.includes(tag))).length;
    if (holders > MAX_RETAG_NOTES) continue;
    if (queriesLeft() < QUERIES_FOR_LATER_PHASES + QUERY_RESERVE + MAX_QUERIES_PER_NOTE_WRITE * holders) {
      run.budgetCutShort = true;
      continue;
    }
    const latest = await retagDreams(workspaceId);
    const history = latest.filter(inGroup);
    if (decisionOn(history).kind !== decision.kind) continue;
    const known = new Map(latest.map((dream) => [dream.key, dream.status]));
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
