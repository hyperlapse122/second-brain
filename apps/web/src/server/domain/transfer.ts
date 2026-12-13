import { and, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.ts";
import { containers, links, notes, workspaces, type Container, type Link, type Note, type Workspace } from "../db/schema.ts";
import { assertFullAccess, listAccessibleWorkspaces, resolveWorkspace, type Access } from "./access.ts";

export const EXPORT_FORMAT = "second-brain/v1";

export interface BrainExport {
  format: typeof EXPORT_FORMAT;
  exportedAt: number;
  workspaces: Workspace[];
  containers: Container[];
  notes: Note[];
  links: Link[];
}

const row = z.record(z.string(), z.unknown());

export const brainImportSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  exportedAt: z.number(),
  workspaces: z.array(row),
  containers: z.array(row),
  notes: z.array(row),
  links: z.array(row),
});
export type BrainImport = z.infer<typeof brainImportSchema>;

export async function exportBrain(access: Access, options: { workspace?: string } = {}): Promise<BrainExport> {
  assertFullAccess(access, "export the brain");
  const ws = options.workspace ? [await resolveWorkspace(access, options.workspace, "read")] : await listAccessibleWorkspaces(access);
  const ids = ws.map((w) => w.id);
  if (ids.length === 0) return { format: EXPORT_FORMAT, exportedAt: Date.now(), workspaces: [], containers: [], notes: [], links: [] };
  const exported = db().select({ id: notes.id }).from(notes).where(inArray(notes.workspaceId, ids));
  const [cs, ns, ls] = await Promise.all([
    db().select().from(containers).where(inArray(containers.workspaceId, ids)),
    db().select().from(notes).where(inArray(notes.workspaceId, ids)),
    db().select().from(links).where(and(inArray(links.sourceId, exported), inArray(links.targetId, exported))),
  ]);
  return { format: EXPORT_FORMAT, exportedAt: Date.now(), workspaces: ws, containers: cs, notes: ns, links: ls };
}

export interface ImportResult {
  workspaces: number;
  containers: number;
  notes: number;
  links: number;
}

/** D1 caps bound parameters per statement, so rows go in one statement each, batched. */
const BATCH = 50;

async function insertEach<T>(rows: T[], build: (row: T) => Parameters<ReturnType<typeof db>["batch"]>[0][number]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < rows.length; i += BATCH) {
    const chunk = rows.slice(i, i + BATCH).map(build);
    if (chunk.length === 0) continue;
    const results = await db().batch(chunk as [typeof chunk[number], ...typeof chunk]);
    for (const r of results as Array<{ meta?: { changes?: number } }>) inserted += r.meta?.changes ?? 0;
  }
  return inserted;
}

export async function importBrain(access: Access, input: BrainImport): Promise<ImportResult> {
  assertFullAccess(access, "import into the brain");
  const data = input as unknown as BrainExport;
  const w = await insertEach(data.workspaces, (row) => db().insert(workspaces).values(row).onConflictDoNothing());
  const c = await insertEach(data.containers, (row) => db().insert(containers).values(row).onConflictDoNothing());
  const n = await insertEach(data.notes, (row) =>
    db()
      .insert(notes)
      .values({ ...row, enrichState: "pending", enrichAttempts: 0, vectorCount: 0 })
      .onConflictDoNothing(),
  );
  const l = await insertEach(data.links, (row) => db().insert(links).values(row).onConflictDoNothing());
  return { workspaces: w, containers: c, notes: n, links: l };
}
