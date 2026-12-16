import { z } from "zod";
import { brief } from "../../domain/brief.ts";
import { listNotes } from "../../domain/notes.ts";
import { briefView, clip, noteViews } from "../../views.ts";
import { noteBlock, noteLine } from "../format.ts";
import { GET_CHARS, workspace, type ToolContext } from "./shared.ts";

/** An in-app path: one leading slash, never `//` or `/\`, which a browser reads as another origin. */
const appPath = z.string().regex(/^\/(?![/\\])/, "Use an in-app path that starts with a single /, such as /notes/n_abc.");

export function registerOverviewTools({ access, tool }: ToolContext): void {
  tool(
    "brief",
    {
      title: "Brief",
      description:
        "What needs attention now: overdue and upcoming tasks, the Inbox backlog, quiet projects, cleanup proposals waiting for approval, and the latest weekly review. Call it at the start of a work session, or when the user asks what is on their plate.",
      input: z.object({ workspace }),
      alwaysLoad: true,
    },
    async (a) => {
      const b = await briefView(await brief(access, a.workspace));
      const list = (rows: typeof b.overdue) => rows.map((v) => `  ${noteLine(v)}`);
      const text = [
        `Overdue (${b.overdue.length}):`,
        ...list(b.overdue),
        `Next 7 days (${b.upcoming.length}):`,
        ...list(b.upcoming),
        `Inbox: ${b.inbox.count} unfiled${b.inbox.oldest.length ? "; oldest:" : ""}`,
        ...list(b.inbox.oldest),
        `Quiet projects (${b.staleProjects.length}): ${b.staleProjects.map((p) => p.name).join(", ") || "none"}`,
        `Captured in the last 7 days: ${b.capturedThisWeek}`,
        ...(b.dreams.pending > 0 ? [`Cleanup proposals waiting for the owner: ${b.dreams.pending} (list_proposals)`] : []),
        b.latestReview ? `Latest weekly review: [${b.latestReview.id}] ${b.latestReview.title}` : "No weekly review yet.",
      ].join("\n");
      return {
        text,
        data: {
          overdue: b.overdue.map((n) => n.id),
          upcoming: b.upcoming.map((n) => n.id),
          inbox: { count: b.inbox.count },
          staleProjects: b.staleProjects.map((p) => p.name),
          capturedThisWeek: b.capturedThisWeek,
          dreams: b.dreams,
          latestReview: b.latestReview?.id ?? null,
        },
      };
    },
  );

  tool(
    "weekly_review",
    {
      title: "Read weekly reviews",
      description:
        "Read the most recent weekly review note for a workspace (written automatically each week), or list the last several with limit above 1. Use it to catch up on themes, open loops, and suggested next actions. It never generates a new review; use generate_weekly_review for that.",
      input: z.object({ workspace, limit: z.number().int().min(1).max(30).default(1).describe("Above 1 lists titles only, newest first.") }),
    },
    async (a) => {
      const rows = await listNotes(access, { workspace: a.workspace, kind: "review", limit: a.limit });
      if (rows.length === 0) return { text: "No weekly review exists yet for this scope.", data: { review: null, reviews: [] } };
      const views = await noteViews(rows);
      if (a.limit > 1) return { text: views.map(noteLine).join("\n"), data: { reviews: views.map((v) => ({ id: v.id, title: v.title, workspace: v.workspace, created: v.created })) } };
      const v = views[0]!;
      return { text: noteBlock(v, GET_CHARS), data: { review: { ...v, content: clip(v.content, GET_CHARS) } } };
    },
  );

  tool(
    "generate_weekly_review",
    {
      title: "Generate a weekly review now",
      description:
        "Write a new Weekly Review note for one workspace right now (the app also writes one each week): themes of the week, Inbox, overdue and upcoming tasks, quiet projects, and next actions. Use it when the user asks for a review outside the schedule. It calls an LLM and can take several seconds. Returns the note id, or nothing when the workspace has no activity to review.",
      input: z.object({ workspace: z.string().min(1).describe("Workspace slug or id.") }),
      write: true,
    },
    async (a) => {
      const { writeWeeklyReview } = await import("../../domain/review.ts");
      const note = await writeWeeklyReview(access, a.workspace);
      if (!note) return { text: `Nothing to review in ${a.workspace}: it is archived, or has no recent notes, overdue tasks, or Inbox items.`, data: { noteId: null } };
      return { text: `Wrote weekly review [${note.id}] ${note.title}. Read it with get.`, data: { noteId: note.id } };
    },
  );

  tool(
    "ask",
    {
      title: "Ask your second brain",
      description:
        "Answer a question in prose from the user's notes (retrieval-augmented), with inline [note_id] citations and the ids of the notes it read. Use it when the user wants a synthesized answer about their own history, plans, or knowledge; use recall when you want the raw notes to reason over yourself. Scoped to the workspaces this connection may access. It calls an LLM and can take several seconds; it fails when no LLM key is configured.",
      input: z.object({ question: z.string().trim().min(1).max(2000), workspace }),
    },
    async (a) => {
      const { askBrain } = await import("../../domain/ask.ts");
      const { answer, sources } = await askBrain(access, a.question, a.workspace);
      return { text: answer, data: { answer, sources } };
    },
  );

  tool(
    "notify",
    {
      title: "Notify the owner",
      description:
        "Send a push notification to the owner's subscribed devices. Use it sparingly, for something the user asked to be told about or that needs attention now (a long task finished, a decision is blocked). Not for routine progress. Reports how many devices received it; zero means push is not configured or no device is subscribed.",
      input: z.object({
        title: z.string().trim().min(1).max(80),
        body: z.string().trim().min(1).max(300),
        url: appPath.default("/").describe("In-app path the notification opens, such as /notes/n_abc."),
      }),
      write: true,
    },
    async (a) => {
      const { assertCanNotify, broadcast } = await import("../../push/send.ts");
      await assertCanNotify();
      const r = await broadcast({ title: a.title, body: a.body, url: a.url, tag: "agent" });
      return {
        text: `Sent to ${r.sent} device(s)${r.failed ? `, ${r.failed} failed` : ""}${r.removed ? `, ${r.removed} stale removed` : ""}.`,
        data: { sent: r.sent, failed: r.failed, removed: r.removed },
      };
    },
  );
}
