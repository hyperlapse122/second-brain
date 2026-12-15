import { noteTitle } from "@/lib/format";
import { CONTAINER_KIND_LABEL, WORKSPACE_KIND_LABEL } from "@/lib/labels";
import type { MentionItem } from "@/lib/mention";
import type { ContainerOption } from "@/lib/queries";
import type { Workspace } from "@/lib/workspace";
import type { NoteRow } from "@/server/fns/rows";

export function workspaceMentionItems(workspaces: readonly Workspace[]): MentionItem[] {
  return workspaces
    .filter((workspace) => workspace.status === "active")
    .map((workspace) => ({
      kind: "workspace",
      id: workspace.id,
      label: workspace.name,
      detail: WORKSPACE_KIND_LABEL[workspace.kind],
      color: workspace.color,
      slug: workspace.slug,
    }));
}

/** Containers, naming the workspace each lives in when the caller can tell; a list from one workspace cannot. */
export function containerMentionItems(
  containers: readonly ContainerOption[],
  workspacesById?: ReadonlyMap<string, { name: string }>,
): MentionItem[] {
  return containers.map((container) => ({
    kind: "container",
    id: container.id,
    label: container.name,
    detail: workspacesById?.get(container.workspaceId)?.name ?? CONTAINER_KIND_LABEL[container.kind],
    workspaceId: container.workspaceId,
  }));
}

export function noteMentionItems(rows: readonly NoteRow[], excludeId?: string): MentionItem[] {
  return rows
    .filter((row) => row.id !== excludeId)
    .map((row) => ({ kind: "note", id: row.id, label: noteTitle(row), workspaceId: row.workspaceId }));
}
