import { eq } from "drizzle-orm";
import { hasLlm } from "../../ai/llm.ts";
import { db } from "../../db/client.ts";
import { workspaces } from "../../db/schema.ts";
import { runContainers } from "./containers.ts";
import { runPairs } from "./pairs.ts";
import { settleStuckDreams } from "./proposals.ts";
import { runRetags } from "./retag.ts";

/** What one night's pass found. Nothing it found has been applied. */
export interface DreamRun {
  created: number;
  judged: number;
}

/** The nightly pass: first settles proposals a dead worker left applying or reverting, then proposes fixes into the approval queue. It changes no note. Safe to rerun; a proposal already stored is not stored again. */
export async function runDreams(): Promise<DreamRun> {
  await settleStuckDreams();
  const active = await db().select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.status, "active"));
  let created = 0;
  for (const { id } of active) created += (await runRetags(id)) + (await runContainers(id));
  if (!hasLlm()) return { created, judged: 0 };
  const pairs = await runPairs(new Set(active.map((w) => w.id)));
  return { created: created + pairs.created, judged: pairs.judged };
}
