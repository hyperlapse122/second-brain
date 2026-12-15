import { eq, like, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.ts";
import { settings, workspaces } from "../db/schema.ts";
import { assertFullAccess, resolveWorkspace, type Access } from "../domain/access.ts";
import { invalid } from "../domain/errors.ts";
import { resolveContainer } from "../domain/notes.ts";

/** One settings row per workspace, keyed `inbound_email:<workspaceId>`. Saving keeps each sender entry in one row. */
const routeSchema = z.object({
  allow: z.array(z.string().min(3)).max(50),
  containerId: z.string().min(1).nullable(),
});

/** `archived` routes keep their entries reserved but take no mail until the workspace is restored. */
export type InboundRoute = z.infer<typeof routeSchema> & { workspaceId: string; archived: boolean };

export interface InboundSettingsInput {
  workspace: string;
  allow: string[];
  container?: string | null;
}

const PREFIX = "inbound_email:";
const assertManage = (access: Access) => assertFullAccess(access, "manage inbound email");

/** Every workspace's route that allows at least one sender, archived workspaces included. */
export async function listInboundRoutes(access: Access): Promise<InboundRoute[]> {
  assertManage(access);
  const [rows, statuses] = await Promise.all([
    db().select().from(settings).where(like(settings.key, `${PREFIX}%`)),
    db().select({ id: workspaces.id, status: workspaces.status }).from(workspaces),
  ]);
  const archived = new Set(statuses.filter((w) => w.status === "archived").map((w) => w.id));
  return rows.flatMap((row) => {
    const parsed = routeSchema.safeParse(row.value);
    if (!row.key.startsWith(PREFIX) || !parsed.success || parsed.data.allow.length === 0) return [];
    const workspaceId = row.key.slice(PREFIX.length);
    return [{ workspaceId, archived: archived.has(workspaceId), ...parsed.data }];
  });
}

export async function getInboundSettings(access: Access, workspaceRef: string): Promise<InboundRoute> {
  assertManage(access);
  const workspace = await resolveWorkspace(access, workspaceRef, "read");
  const row = await db().select().from(settings).where(eq(settings.key, PREFIX + workspace.id)).get();
  const parsed = routeSchema.safeParse(row?.value);
  return { workspaceId: workspace.id, archived: workspace.status === "archived", ...(parsed.success ? parsed.data : { allow: [], containerId: null }) };
}

export async function saveInboundSettings(access: Access, input: InboundSettingsInput): Promise<InboundRoute> {
  assertManage(access);
  const workspace = await resolveWorkspace(access, input.workspace, "write");
  const container = input.container ? await resolveContainer(workspace.id, input.container) : null;
  const allow = [...new Set(input.allow.map((a) => a.trim().toLowerCase()).filter(Boolean))];
  const bad = allow.find((a) => a.length < 3 || !a.includes("@"));
  if (bad) throw invalid(`"${bad}" is not an address (me@example.com) or a domain (@example.com)`);
  if (allow.length > 50) throw invalid("Allow at most 50 senders");

  const key = PREFIX + workspace.id;
  const value = { allow, containerId: container?.id ?? null };
  // One statement checks and writes, so two saves cannot both claim an entry for different workspaces.
  const result = await db().run(sql`
    INSERT INTO ${settings} (key, value, updated_at)
    SELECT ${key}, ${JSON.stringify(value)}, ${Date.now()}
    WHERE NOT EXISTS (
      SELECT 1 FROM ${settings} AS other, json_each(other.value, '$.allow') AS entry
      WHERE other.key LIKE 'inbound!_email:%' ESCAPE '!' AND other.key <> ${key}
        AND entry.value IN (SELECT value FROM json_each(${JSON.stringify(allow)}))
    )
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`);
  if (result.meta.changes === 0) throw await takenError(access, workspace.id, allow);
  return { workspaceId: workspace.id, archived: workspace.status === "archived", ...value };
}

async function takenError(access: Access, workspaceId: string, allow: string[]) {
  const owner = (await listInboundRoutes(access)).find((r) => r.workspaceId !== workspaceId && r.allow.some((a) => allow.includes(a)));
  const entry = owner?.allow.find((a) => allow.includes(a));
  if (!owner || !entry) return invalid("Another workspace claimed one of these senders; reload and try again");
  const other = await db().select({ name: workspaces.name }).from(workspaces).where(eq(workspaces.id, owner.workspaceId)).get();
  return invalid(`"${entry}" already sends mail to workspace "${other?.name ?? owner.workspaceId}"; remove it there first`);
}
