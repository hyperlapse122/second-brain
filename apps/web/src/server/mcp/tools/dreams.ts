import { z } from "zod";
import { DREAM_STATUSES, isDreamInProgress } from "../../../shared/enums.ts";
import { listAccessibleWorkspaces } from "../../domain/access.ts";
import { DREAM_ACTIONS, listDreams, resolveDream, type DreamView } from "../../domain/dreams/proposals.ts";
import { oneLine } from "../../views.ts";
import { workspace, type ToolContext } from "./shared.ts";

function describe(view: DreamView, slug: string): string {
  const c = view.change;
  const titled = (id: string) => `[${id}] ${view.titles[id] ?? id}`;
  const what =
    c.kind === "merge"
      ? `keep ${titled(c.keepId)}, rewritten as "${c.title}" (${oneLine(c.content, 120)}); trash ${c.absorbIds.map(titled).join(", ")}`
      : c.kind === "supersede"
        ? `${titled(c.newerId)} replaces ${titled(c.olderId)}, which becomes deprecated`
        : c.kind === "retag"
          ? `rewrite ${c.from.map((t) => `#${t}`).join(", ")} to #${c.to} on ${view.affected ?? "?"} notes`
          : c.kind === "archive"
            ? `archive container ${titled(c.containerId)}`
            : `move note ${titled(c.noteId)} into container ${titled(c.containerId)}`;
  const status = isDreamInProgress(view.status)
    ? `${view.status} (in progress, wait)`
    : view.status === "applied" && !view.revertible
      ? "applied (cannot be reverted: a note it needs was purged from the trash)"
      : view.status;
  return `[${view.id}] ${c.kind} · ${slug} · ${status} — ${view.reason}\n  ${what}`;
}

export function registerDreamTools({ access, tool }: ToolContext): void {
  tool(
    "list_proposals",
    {
      title: "List cleanup proposals",
      description:
        "List the fixes the nightly dream pass proposed: merging duplicate notes, deprecating a note a newer one replaces, unifying spelling variants of a tag, archiving a project whose deadline passed or that went quiet, and moving an inbox note into the container its suggestion names. A pair of notes is judged again after either note changes, unless a proposal for it was already applied or dismissed. Nothing is applied until the owner or a client with write access calls resolve_proposal. Defaults to every status; pass status pending for the queue. A proposal that is applying or reverting is being worked on and cannot be resolved until it finishes.",
      input: z.object({ workspace, status: z.enum(DREAM_STATUSES).optional() }),
    },
    async (a) => {
      const [views, workspaces] = await Promise.all([listDreams(access, a), listAccessibleWorkspaces(access)]);
      const slugs = new Map(workspaces.map((w) => [w.id, w.slug]));
      return {
        text: views.length ? views.map((v) => describe(v, slugs.get(v.workspaceId) ?? v.workspaceId)).join("\n") : "No proposals.",
        data: { proposals: views.map((v) => ({ id: v.id, workspace: slugs.get(v.workspaceId) ?? v.workspaceId, status: v.status, reason: v.reason, change: v.change, titles: v.titles, affected: v.affected, revertible: v.revertible })) },
      };
    },
  );

  tool(
    "resolve_proposal",
    {
      title: "Apply, dismiss, or revert a proposal",
      description:
        "apply makes a pending proposal's change (merge writes the merged note and trashes the duplicate; supersede deprecates the outdated note; retag rewrites tags), dismiss drops it for good, revert undoes an applied one. A proposal whose notes changed since it was made turns stale and changes nothing; a revert is refused once a note it touched was edited, or once the trash purged one. Applying twice does nothing the second time, and a proposal that is applying or reverting refuses any other action until it finishes. Ask the owner before you apply.",
      input: z.object({ id: z.string(), action: z.enum(DREAM_ACTIONS) }),
      write: true,
    },
    async (a) => {
      const row = await resolveDream(access, a.id, a.action);
      return { text: `Proposal [${row.id}] is now ${row.status}.`, data: { id: row.id, status: row.status } };
    },
  );
}
