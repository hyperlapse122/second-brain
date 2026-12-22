import { z } from "zod";
import { DREAM_LIST_LIMIT } from "../../../shared/dream.ts";
import { DREAM_STATUSES, isDreamInProgress } from "../../../shared/enums.ts";
import { listAccessibleWorkspaces } from "../../domain/access.ts";
import { DREAM_ACTIONS, listDreams, resolveDream, type DreamView } from "../../domain/dreams/proposals.ts";
import { runDreamRound } from "../../domain/dreams/run.ts";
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
          ? `rewrite ${c.from.map((t) => `#${t}`).join(", ")} to #${c.to} on ${view.status === "pending" ? (view.affected ?? "?") : Object.keys(view.applied ?? {}).length} notes`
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
        "List the fixes the dream pass, nightly or started with run_dreams, proposed: merging notes that belong together, deprecating a note a newer one replaces, unifying spelling variants of a tag, archiving a project whose deadline passed or that went quiet, and moving an inbox note into the container its suggestion names. A pair of notes is judged again after either note changes, unless a proposal for it was already applied or dismissed. Spelling variants of a tag are unified at once without approval and listed as applied, so they can be reverted; nothing else is applied until the owner or a client with write access calls resolve_proposal. Defaults to every status; pass status pending for the queue. A proposal that is applying or reverting is being worked on and cannot be resolved until it finishes.",
      input: z.object({ workspace, status: z.enum(DREAM_STATUSES).optional() }),
    },
    async (a) => {
      const [views, workspaces] = await Promise.all([listDreams(access, a), listAccessibleWorkspaces(access)]);
      const slugs = new Map(workspaces.map((w) => [w.id, w.slug]));
      return {
        text: views.length ? [...views.map((v) => describe(v, slugs.get(v.workspaceId) ?? v.workspaceId)), ...(views.length === DREAM_LIST_LIMIT ? [`A listing shows at most the newest ${DREAM_LIST_LIMIT}; resolve some to see any others.`] : [])].join("\n") : "No proposals.",
        data: { proposals: views.map((v) => ({ id: v.id, workspace: slugs.get(v.workspaceId) ?? v.workspaceId, status: v.status, reason: v.reason, change: v.change, titles: v.titles, affected: v.affected, revertible: v.revertible })) },
      };
    },
  );

  tool(
    "run_dreams",
    {
      title: "Look for cleanups now",
      description:
        "Look for cleanups right now instead of waiting for the nightly dream pass. It unifies spelling variants of a tag at once, without approval (resolve_proposal can revert each), and queues every other fix as a proposal without changing a note; read the queue with list_proposals. Without a workspace it covers every active workspace you may access. One call judges up to 10 pairs of related notes with an LLM and can take a minute. When the result says more is true, work is left: call it again to go on. Use it when the user asks to clean up or tidy their notes.",
      input: z.object({ workspace: z.string().optional().describe("Workspace slug or id. Omit for every active workspace you may access.") }),
      write: true,
    },
    async (a) => {
      const r = await runDreamRound(access, a.workspace);
      const text = [
        r.applied > 0 ? `Unified the spellings of ${r.applied} tag(s); list_proposals with status applied shows them.` : "",
        `Queued ${r.created} new proposal(s) after judging ${r.judged} pair(s).`,
        r.failed > 0 ? `${r.failed} pair(s) could not be judged and stay for a later run.` : "",
        r.more ? "More is waiting: call run_dreams again." : r.failed > 0 ? "" : "Nothing more to find now.",
      ];
      return { text: text.filter(Boolean).join(" "), data: { ...r } };
    },
  );

  tool(
    "resolve_proposal",
    {
      title: "Apply, dismiss, or revert a proposal",
      description:
        "apply makes a pending proposal's change (merge writes the merged note and trashes the duplicate, whose pin and links the kept note takes over; supersede deprecates the outdated note; retag rewrites tags), dismiss drops it for good, revert undoes an applied one. A tag whose unification was dismissed, or that someone asked to revert, is never unified again on its own. A proposal whose notes changed since it was made turns stale and changes nothing; a revert is refused once a note it touched was edited, or once the trash purged one. Applying twice does nothing the second time, and a proposal that is applying or reverting refuses any other action until it finishes. Ask the owner before you apply.",
      input: z.object({ id: z.string(), action: z.enum(DREAM_ACTIONS) }),
      write: true,
    },
    async (a) => {
      const row = await resolveDream(access, a.id, a.action);
      return { text: `Proposal [${row.id}] is now ${row.status}.`, data: { id: row.id, status: row.status } };
    },
  );
}
