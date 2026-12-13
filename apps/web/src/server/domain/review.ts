import { chat } from "@tanstack/ai";
import { and, eq, gte, isNull } from "drizzle-orm";
import { seoulDate } from "../../shared/seoul.ts";
import { hasLlm, smartModel } from "../ai/llm.ts";
import { db } from "../db/client.ts";
import { notes, type Note } from "../db/schema.ts";
import { assertCanWrite, resolveWorkspace, type Access } from "./access.ts";
import { brief } from "./brief.ts";
import { captureNote } from "./notes.ts";

const DAY = 86_400_000;

const line = (n: Note) => {
  const label = (n.title || n.content.slice(0, 80)).replace(/[[\]\n]/g, " ").trim();
  return `- [${label}](/notes/${n.id})${n.dueAt ? ` · 기한 ${seoulDate(n.dueAt)}` : ""}`;
};

export async function writeWeeklyReview(access: Access, workspace: string): Promise<Note | null> {
  assertCanWrite(access);
  const ws = await resolveWorkspace(access, workspace, "write");
  if (ws.status !== "active") return null;
  const b = await brief(access, ws.id);
  const recent = await db()
    .select()
    .from(notes)
    .where(and(eq(notes.workspaceId, ws.id), isNull(notes.deletedAt), gte(notes.createdAt, Date.now() - 7 * DAY)))
    .limit(80);
  if (recent.length === 0 && b.overdue.length === 0 && b.inbox.count === 0) return null;

  const checklist = [
    `## 인박스 (${b.inbox.count})`,
    ...b.inbox.oldest.map(line),
    `## 기한 지남 (${b.overdue.length})`,
    ...b.overdue.map(line),
    `## 다가오는 7일 (${b.upcoming.length})`,
    ...b.upcoming.map(line),
    `## 조용한 프로젝트 (${b.staleProjects.length})`,
    ...b.staleProjects.map(
      (p) => `- [${p.name}](/para/${p.id}) · ${Math.round((Date.now() - (p.lastActivityAt ?? p.createdAt)) / DAY)}일째 움직임 없음`,
    ),
  ].join("\n");

  let narrative = "";
  if (hasLlm() && recent.length > 0) {
    const result = await chat({
      adapter: await smartModel(),
      threadId: `review:${ws.id}`,
      stream: false,
      messages: [
        {
          role: "user",
          content: [
            `Write this week's review for the "${ws.name}" workspace of a personal second brain, in the language most notes use.`,
            "Follow Tiago Forte's Weekly Review: what was captured and what themes emerge, which projects moved,",
            "what to archive, and the three most useful next actions. Cite notes by [id]. Keep it under 300 words, Markdown.",
            "Start directly with the first section: the note already has a title, so add no title heading.",
            "<notes>",
            ...recent.map((n) => `[${n.id}] (${n.kind}) ${n.title}\n${(n.summary || n.content).slice(0, 600)}`),
            "</notes>",
            "<checklist>",
            checklist,
            "</checklist>",
          ].join("\n"),
        },
      ],
    });
    narrative = result.text;
  }

  return captureNote(access, {
    workspace: ws.id,
    title: `주간 리뷰 ${seoulDate(Date.now())}`,
    content: [narrative, checklist].filter(Boolean).join("\n\n"),
    kind: "review",
    tags: ["weekly-review"],
    source: "review",
  });
}
