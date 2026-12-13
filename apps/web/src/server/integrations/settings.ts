import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db/client.ts";
import { settings } from "../db/schema.ts";
import { assertFullAccess, resolveWorkspace, type Access } from "../domain/access.ts";
import { invalid } from "../domain/errors.ts";
import { resolveContainer } from "../domain/notes.ts";

const inboundSchema = z.object({
  allow: z.array(z.string().min(3)).max(50),
  workspaceId: z.string().min(1).nullable(),
  containerId: z.string().min(1).nullable(),
});
export type InboundSettings = z.infer<typeof inboundSchema>;

export interface InboundSettingsInput {
  allow: string[];
  workspace?: string | null;
  container?: string | null;
}

const KEY = "inbound_email";
const EMPTY: InboundSettings = { allow: [], workspaceId: null, containerId: null };
const assertManage = (access: Access) => assertFullAccess(access, "manage inbound email");

export async function getInboundSettings(access: Access): Promise<InboundSettings> {
  assertManage(access);
  const row = await db().select().from(settings).where(eq(settings.key, KEY)).get();
  const parsed = inboundSchema.safeParse(row?.value);
  return parsed.success ? parsed.data : EMPTY;
}

export async function saveInboundSettings(access: Access, input: InboundSettingsInput): Promise<InboundSettings> {
  assertManage(access);
  if (input.container && !input.workspace) throw invalid("Name the workspace too when choosing a container");
  const workspace = input.workspace ? await resolveWorkspace(access, input.workspace, "write") : null;
  const container = workspace && input.container ? await resolveContainer(workspace.id, input.container) : null;
  const allow = [...new Set(input.allow.map((a) => a.trim().toLowerCase()).filter(Boolean))];
  const bad = allow.find((a) => a.length < 3 || !a.includes("@"));
  if (bad) throw invalid(`"${bad}" is not an address (me@example.com) or a domain (@example.com)`);
  if (allow.length > 50) throw invalid("Allow at most 50 senders");
  const clean: InboundSettings = { allow, workspaceId: workspace?.id ?? null, containerId: container?.id ?? null };
  await db()
    .insert(settings)
    .values({ key: KEY, value: clean })
    .onConflictDoUpdate({ target: settings.key, set: { value: clean, updatedAt: Date.now() } });
  return clean;
}
