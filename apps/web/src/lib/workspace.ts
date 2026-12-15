import { notFound, useSearch } from "@tanstack/react-router";
import { useSuspenseQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { workspacesQuery } from "./queries";

export function useWorkspaceScope() {
  const { ws } = useSearch({ strict: false }) as { ws?: string };
  const { data: workspaces } = useSuspenseQuery(workspacesQuery());
  const wsById = useMemo(() => new Map(workspaces.map((w) => [w.id, w])), [workspaces]);
  const current = ws ? workspaces.find((w) => w.slug === ws || w.id === ws) ?? null : null;
  return { workspaces, wsById, current, slug: current?.slug };
}

export type Workspace = ReturnType<typeof useWorkspaceScope>["workspaces"][number];

/** The workspace a `/settings/workspace/$slug` route names. The route loader rejects unknown slugs, so a miss here means it vanished meanwhile. */
export function useWorkspaceBySlug(slug: string): Workspace {
  const { data } = useSuspenseQuery(workspacesQuery());
  const workspace = data.find((w) => w.slug === slug);
  if (!workspace) throw notFound();
  return workspace;
}
