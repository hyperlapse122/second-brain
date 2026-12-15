import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { containerMentionItems, workspaceMentionItems } from "@/lib/mention-candidates";
import { containersQuery } from "@/lib/queries";
import { useWorkspaceScope } from "@/lib/workspace";
import { useMentionNotes } from "./use-mention-notes";

/** Every workspace, active container, and matching note the owner can reach: what an input that is not tied to one workspace offers. */
export function useMentionCandidates() {
  const { workspaces, wsById } = useWorkspaceScope();
  const containers = useQuery(containersQuery({ status: "active" }));
  const notes = useMentionNotes();
  const items = useMemo(
    () => [
      ...workspaceMentionItems(workspaces),
      ...containerMentionItems((containers.data ?? []).filter((c) => wsById.get(c.workspaceId)?.status === "active"), wsById),
      ...notes.items,
    ],
    [workspaces, wsById, containers.data, notes.items],
  );
  return { items, pending: notes.pending, onQueryChange: notes.onQueryChange };
}
