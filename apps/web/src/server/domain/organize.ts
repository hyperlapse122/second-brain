import { and, count, eq, inArray, isNull, max } from "drizzle-orm";
import type { LifecycleStatus, WorkspaceColor, WorkspaceKind } from "../../shared/enums.ts";
import { nameKey } from "../../shared/names.ts";
import { db } from "../db/client.ts";
import { containers, inboxNote, notes, workspaces, type Container, type ContainerKind, type NewContainer, type Workspace } from "../db/schema.ts";
import { newId } from "../lib/ids.ts";
import { serialize } from "../lib/serialize.ts";
import { assertCanRead, assertCanWrite, assertFullAccess, listAccessibleWorkspaces, readScope, resolveWorkspace, type Access } from "./access.ts";
import { conflict, invalid, notFound } from "./errors.ts";

const SLUG = /^[a-z0-9][a-z0-9-]{0,39}$/;

export interface WorkspaceSummary extends Workspace {
  noteCount: number;
  inboxCount: number;
}

export async function listWorkspaces(access: Access): Promise<WorkspaceSummary[]> {
  const rows = await listAccessibleWorkspaces(access);
  if (rows.length === 0) return [];
  const workspaceIds = rows.map((r) => r.id);
  const [counts, inboxCounts] = await Promise.all([
    db()
      .select({ workspaceId: notes.workspaceId, total: count() })
      .from(notes)
      .where(and(inArray(notes.workspaceId, workspaceIds), isNull(notes.deletedAt)))
      .groupBy(notes.workspaceId),
    db()
      .select({ workspaceId: notes.workspaceId, inbox: count() })
      .from(notes)
      .where(and(inArray(notes.workspaceId, workspaceIds), isNull(notes.deletedAt), inboxNote))
      .groupBy(notes.workspaceId),
  ]);
  const totalById = new Map(counts.map((c) => [c.workspaceId, c.total]));
  const inboxById = new Map(inboxCounts.map((c) => [c.workspaceId, c.inbox]));
  return rows.map((w) => ({ ...w, noteCount: totalById.get(w.id) ?? 0, inboxCount: inboxById.get(w.id) ?? 0 }));
}

export interface WorkspaceInput {
  slug: string;
  name: string;
  kind: WorkspaceKind;
  color?: WorkspaceColor;
  description?: string;
}

export async function createWorkspace(access: Access, input: WorkspaceInput): Promise<Workspace> {
  assertFullAccess(access, "manage workspaces");
  const slug = input.slug.trim().toLowerCase();
  if (!SLUG.test(slug)) throw invalid("Slug must be lowercase letters, digits, and dashes");
  return db()
    .insert(workspaces)
    .values({
      id: newId("ws"),
      slug,
      name: input.name.trim(),
      kind: input.kind,
      color: input.color ?? "slate",
      description: input.description ?? "",
    })
    .returning()
    .get();
}

export async function updateWorkspace(
  access: Access,
  id: string,
  patch: Partial<Omit<WorkspaceInput, "slug">> & { status?: LifecycleStatus },
): Promise<Workspace> {
  assertFullAccess(access, "manage workspaces");
  const row = await db().update(workspaces).set(patch).where(eq(workspaces.id, id)).returning().get();
  if (!row) throw notFound("Workspace");
  return row;
}

export interface ContainerSummary extends Container {
  noteCount: number;
  lastActivityAt: number | null;
}

export async function listContainers(
  access: Access,
  input: { workspace?: string; kind?: ContainerKind; status?: LifecycleStatus } = {},
): Promise<ContainerSummary[]> {
  const scope = await readScope(access, input.workspace);
  if (scope.length === 0) return [];
  const where = [inArray(containers.workspaceId, scope)];
  if (input.kind) where.push(eq(containers.kind, input.kind));
  if (input.status) where.push(eq(containers.status, input.status));
  const rows = await db()
    .select()
    .from(containers)
    .where(and(...where))
    .orderBy(containers.kind, containers.name);
  if (rows.length === 0) return [];
  const stats = await db()
    .select({ containerId: notes.containerId, total: count(), last: max(notes.updatedAt) })
    .from(notes)
    .where(and(inArray(notes.containerId, rows.map((r) => r.id)), isNull(notes.deletedAt)))
    .groupBy(notes.containerId);
  const byId = new Map(stats.map((s) => [s.containerId, s]));
  return rows.map((c) => ({ ...c, noteCount: byId.get(c.id)?.total ?? 0, lastActivityAt: byId.get(c.id)?.last ?? null }));
}

export interface ContainerInput {
  workspace?: string;
  kind: ContainerKind;
  name: string;
  description?: string;
  outcome?: string;
  deadlineAt?: number | null;
}

const CONTAINER_ID_PREFIX: Record<ContainerKind, string> = { project: "pj", area: "ar", resource: "rs" };
const containerLocks = new Map<string, Promise<unknown>>();

export async function createContainer(access: Access, input: ContainerInput): Promise<Container> {
  assertCanWrite(access);
  const workspace = await resolveWorkspace(access, input.workspace, "write");
  const name = input.name.trim();
  if (!name) throw invalid("Name is required");
  return db()
    .insert(containers)
    .values({
      id: newId(CONTAINER_ID_PREFIX[input.kind]),
      workspaceId: workspace.id,
      kind: input.kind,
      name: name.slice(0, 120),
      description: input.description ?? "",
      outcome: input.outcome ?? "",
      deadlineAt: input.deadlineAt ?? null,
    })
    .returning()
    .get();
}

/** Reuses an active container of that kind and name, so a retried request never makes a second one. */
export async function ensureContainer(
  access: Access,
  workspaceId: string,
  input: NewContainer,
): Promise<{ container: Container; created: boolean }> {
  assertCanWrite(access);
  const workspace = await resolveWorkspace(access, workspaceId, "write");
  const name = input.name.trim().slice(0, 120);
  if (!name) throw invalid("Name is required");
  const keyed = nameKey(name);
  return serialize(containerLocks, `${workspace.id}:${input.kind}:${keyed}`, async () => {
    const active = await db()
      .select()
      .from(containers)
      .where(
        and(
          eq(containers.workspaceId, workspace.id),
          eq(containers.kind, input.kind),
          eq(containers.status, "active"),
        ),
      )
      .orderBy(containers.createdAt, containers.id);
    const existing = active.find((container) => nameKey(container.name) === keyed);
    if (existing) return { container: existing, created: false };
    const container = await db()
      .insert(containers)
      .values({
        id: newId(CONTAINER_ID_PREFIX[input.kind]),
        workspaceId: workspace.id,
        kind: input.kind,
        name,
        description: input.description,
        outcome: input.outcome,
      })
      .returning()
      .get();
    return { container, created: true };
  });
}

export async function getContainer(access: Access, id: string): Promise<Container> {
  const row = await db().select().from(containers).where(eq(containers.id, id)).get();
  if (!row) throw notFound("Container");
  assertCanRead(access, row.workspaceId);
  return row;
}

export async function updateContainer(
  access: Access,
  id: string,
  patch: Partial<Omit<ContainerInput, "workspace">> & { status?: LifecycleStatus },
): Promise<Container> {
  assertCanWrite(access);
  let current = await getContainer(access, id);
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await db()
      .update(containers)
      .set({ ...patch, version: current.version + 1, writeToken: newId("w"), updatedAt: Date.now() })
      .where(and(eq(containers.id, id), eq(containers.version, current.version)))
      .returning()
      .get();
    if (row) return row;
    current = await getContainer(access, id);
  }
  throw conflict("The container changed while it was being updated; try again");
}
