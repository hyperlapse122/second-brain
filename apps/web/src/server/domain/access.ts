import { eq, or } from "drizzle-orm";
import { db } from "../db/client.ts";
import { workspaces, type Workspace } from "../db/schema.ts";
import { forbidden, invalid, notFound } from "./errors.ts";

export type Channel = "web" | "mcp" | "api" | "binding" | "system";

export interface Access {
  readonly actor: string;
  readonly channel: Channel;
  readonly client: string;
  readonly workspaces: ReadonlySet<string> | "all";
  readonly defaultWorkspaceId: string;
  readonly canWrite: boolean;
}

export const PERSONAL_WORKSPACE_ID = "ws_personal";

export function ownerAccess(channel: Channel, client = ""): Access {
  return { actor: "owner", channel, client, workspaces: "all", defaultWorkspaceId: PERSONAL_WORKSPACE_ID, canWrite: true };
}

export interface WorkspaceGrant {
  workspaceIds: string[] | null;
  defaultWorkspaceId: string;
}

export function accessFromGrant(
  grant: WorkspaceGrant,
  who: Pick<Access, "actor" | "channel" | "client" | "canWrite">,
): Access {
  return {
    ...who,
    workspaces: grant.workspaceIds === null ? "all" : new Set(grant.workspaceIds),
    defaultWorkspaceId: grant.defaultWorkspaceId,
  };
}

export function canRead(access: Access, workspaceId: string): boolean {
  return access.workspaces === "all" || access.workspaces.has(workspaceId);
}

export function assertCanRead(access: Access, workspaceId: string): void {
  if (!canRead(access, workspaceId)) throw forbidden("This client cannot access that workspace");
}

export async function listAccessibleWorkspaces(access: Access): Promise<Workspace[]> {
  const rows = await db().select().from(workspaces).orderBy(workspaces.createdAt);
  return rows.filter((w) => canRead(access, w.id));
}

export async function resolveWorkspace(
  access: Access,
  ref: string | undefined | null,
  purpose: "read" | "write",
): Promise<Workspace> {
  const key = ref?.trim() || access.defaultWorkspaceId;
  const row = await db()
    .select()
    .from(workspaces)
    .where(or(eq(workspaces.id, key), eq(workspaces.slug, key)))
    .get();
  if (!row) throw notFound(`Workspace "${key}"`);
  assertCanRead(access, row.id);
  if (purpose === "write" && row.status === "archived" && !ref) {
    throw invalid(`Workspace "${row.slug}" is archived; name it explicitly to write there`);
  }
  return row;
}

export async function readScope(access: Access, ref?: string | null): Promise<string[]> {
  if (ref) return [(await resolveWorkspace(access, ref, "read")).id];
  if (access.workspaces !== "all") return [...access.workspaces];
  return (await listAccessibleWorkspaces(access)).map((w) => w.id);
}

export function assertCanWrite(access: Access): void {
  if (!access.canWrite) throw forbidden("This client has read-only access");
}

export function assertFullAccess(access: Access, what: string): void {
  if (access.workspaces !== "all" || !access.canWrite) throw forbidden(`Only the owner can ${what}`);
}

export function assertOwnerSession(access: Access, what: string): void {
  if (access.actor !== "owner") throw forbidden(`Only the owner can ${what}`);
}
