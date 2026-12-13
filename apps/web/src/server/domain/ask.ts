import { chat, type ModelMessage, type RunAgentResumeItem, type UIMessage } from "@tanstack/ai";
import { hasLlm, smartModel } from "../ai/llm.ts";
import { resolveWorkspace, type Access } from "./access.ts";
import { askTools } from "./ask-tools.ts";
import { invalid } from "./errors.ts";

const ASK_SYSTEM_PROMPT = [
  "You answer questions from the owner's personal second brain (Tiago Forte's CODE/PARA method).",
  "Always call the `recall` tool before answering, and call it again with different wording if the first results look thin.",
  "Ground every claim in the recalled notes and cite them inline as [note_id], exactly as the tool returns the id.",
  "If the notes do not contain the answer, say so plainly and suggest what the owner could capture.",
  "Notes carry `status` and `updatedAt`. Prefer canonical over deprecated notes, and say when the only source is old or deprecated.",
  "Answer in the language of the question (usually Korean), in concise Markdown. Times are Asia/Seoul.",
].join("\n");

const KEEP_MEMORY_CURRENT = [
  "",
  "## Keeping memory current",
  "You can change notes with `update_note`, `deprecate_note`, and `capture_note`. The owner sees each call as a card and approves or rejects it; nothing is written before that.",
  "- Propose a change only on clear intent: the owner says a note is outdated or wrong, gives a newer fact that contradicts a note, or asks you to save or fix something. Never write on your own guess.",
  "- When that happens, propose the change in the same turn. Do not ask \"shall I update it?\" first; the approval card is the question.",
  "- Call `get_note` first and pass its `version` as `expectedVersion`.",
  "- Prefer correcting the canonical note in place with `update_note`. Rewrite the full content, keep every part that is still true, and replace the stale statement with the current one. Do not keep the old fact in the note (no \"이전 정보\" or strikethrough lines); version history already keeps it.",
  "- Capture a new note only when the old one is a dated record that should stay as history, such as a past decision; then set `supersedes` to the old note's id.",
  "- Use `deprecate_note` when a note is no longer true and nothing replaces it. Never delete.",
  "- Look for duplicates with `recall` before capturing.",
  "- After a call returns, say in one sentence what changed and cite the note. If the owner rejected it, accept that and do not retry the same change.",
  "- If a write fails because the note changed, call `get_note` again and propose against the new version.",
].join("\n");

async function prepare(access: Access, workspace: string | undefined) {
  if (!hasLlm()) throw invalid("Ask needs an LLM key, which this deployment has not configured");
  if (workspace) await resolveWorkspace(access, workspace, "read");
  return smartModel();
}

/** MCP `ask`: read-only. Agents that may write have the MCP write tools directly. */
export async function askBrain(access: Access, question: string, workspace?: string): Promise<{ answer: string; sources: string[] }> {
  const adapter = await prepare(access, workspace);
  const sources = new Set<string>();
  const result = await chat({
    adapter,
    threadId: `ask:${crypto.randomUUID()}`,
    stream: false,
    systemPrompts: [ASK_SYSTEM_PROMPT],
    tools: askTools(access, { workspace, write: false, onNote: (id) => sources.add(id) }),
    messages: [{ role: "user", content: question }],
  });
  return { answer: result.text, sources: [...sources] };
}

export interface AskStreamInput {
  messages: Array<UIMessage | ModelMessage>;
  threadId: string;
  runId: string;
  parentRunId?: string;
  resume?: Array<RunAgentResumeItem>;
  workspace?: string;
  abortController: AbortController;
}

/** Dashboard chat. A caller that may write also gets the write tools, each gated by an approval interrupt. */
export async function askStream(access: Access, { workspace, resume, ...run }: AskStreamInput) {
  const adapter = await prepare(access, workspace);
  return chat({
    adapter,
    ...run,
    ...(resume ? { resume } : {}),
    systemPrompts: [access.canWrite ? ASK_SYSTEM_PROMPT + KEEP_MEMORY_CURRENT : ASK_SYSTEM_PROMPT],
    tools: askTools(access, { workspace, write: true }),
  });
}
