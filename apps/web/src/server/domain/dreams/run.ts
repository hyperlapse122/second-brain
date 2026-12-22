import { and, eq, inArray } from "drizzle-orm";
import { hasLlm } from "../../ai/llm.ts";
import { db } from "../../db/client.ts";
import { withQueryBudget } from "../../db/query-budget.ts";
import { workspaces } from "../../db/schema.ts";
import { assertCanWrite, readScope, type Access } from "../access.ts";
import { runContainers } from "./containers.ts";
import { runPairs, type PairLimits, type PairsRun } from "./pairs.ts";
import { settleStuckDreams } from "./proposals.ts";
import { runRetags } from "./retag.ts";

/** What one pass found. Nothing it found has been applied. */
export type DreamRun = PairsRun;

/** The nightly cron may run for 15 minutes, and other steps share them. */
export const NIGHTLY: PairLimits = { judgments: 60, startWithinMs: 8 * 60_000 };
/** Someone waits for a round, so it is short; the caller asks for another while `more` is true. */
export const ROUND: PairLimits = { judgments: 10, startWithinMs: 30_000 };

/**
 * One pass over the active workspaces, or those among `scope`: first settles proposals a dead worker left applying or
 * reverting, then proposes fixes into the approval queue. It changes no note. Safe to rerun, and safe beside another
 * run; a proposal already stored is not stored again.
 */
export async function runDreams(limits: PairLimits = NIGHTLY, scope?: readonly string[]): Promise<DreamRun> {
  await settleStuckDreams(scope);
  const active = await db()
    .select({ id: workspaces.id })
    .from(workspaces)
    .where(and(eq(workspaces.status, "active"), scope && inArray(workspaces.id, [...scope])));
  const ids = active.map((w) => w.id);
  let created = 0;
  for (const id of ids) created += (await runRetags(id)) + (await runContainers(id));
  if (!hasLlm()) return { created, judged: 0, failed: 0, more: false };
  const pairs = await runPairs(ids, limits);
  return { ...pairs, created: created + pairs.created };
}

/** One round the owner or a client asked for, over the workspaces it may write to. */
export async function runDreamRound(access: Access, workspace?: string): Promise<DreamRun> {
  assertCanWrite(access);
  const scope = await readScope(access, workspace);
  return withQueryBudget(() => runDreams(ROUND, scope));
}
