import { chat, toolDefinition, type ModelMessage, type UIMessage } from "@tanstack/ai";
import { z } from "zod";
import { hasLlm, smartModel } from "../ai/llm.ts";
import { resolveWorkspace, type Access } from "./access.ts";
import { invalid } from "./errors.ts";
import { recall } from "./recall.ts";

const ASK_SYSTEM_PROMPT = [
  "You answer questions from the owner's personal second brain (Tiago Forte's CODE/PARA method).",
  "Always call the `recall` tool before answering, and call it again with different wording if the first results look thin.",
  "Ground every claim in the recalled notes and cite them inline as [note_id], exactly as the tool returns the id.",
  "If the notes do not contain the answer, say so plainly and suggest what the owner could capture.",
  "Answer in the language of the question (usually Korean), in concise Markdown. Times are Asia/Seoul.",
].join("\n");

function askRecallTool(access: Access, workspace?: string, onNote?: (id: string) => void) {
  return toolDefinition({
    name: "recall",
    description: "Search the owner's notes by meaning and keywords. Returns the best matching notes with ids.",
    inputSchema: z.object({ query: z.string().min(1).describe("What to look for, in natural language") }),
  }).server(async ({ query }) => {
    const result = await recall(access, { query, workspace, limit: 8 });
    return {
      notes: result.hits.map((h) => {
        onNote?.(h.note.id);
        return {
          id: h.note.id,
          title: h.note.title,
          kind: h.note.kind,
          createdAt: new Date(h.note.createdAt).toISOString(),
          text: (h.note.summary ? `${h.note.summary}\n\n` : "") + h.note.content.slice(0, 2000),
        };
      }),
    };
  });
}

async function prepare(access: Access, workspace: string | undefined) {
  if (!hasLlm()) throw invalid("Ask needs an LLM key, which this deployment has not configured");
  if (workspace) await resolveWorkspace(access, workspace, "read");
  return smartModel();
}

export async function askBrain(access: Access, question: string, workspace?: string): Promise<{ answer: string; sources: string[] }> {
  const adapter = await prepare(access, workspace);
  const sources = new Set<string>();
  const result = await chat({
    adapter,
    threadId: `ask:${crypto.randomUUID()}`,
    stream: false,
    systemPrompts: [ASK_SYSTEM_PROMPT],
    tools: [askRecallTool(access, workspace, (id) => sources.add(id))],
    messages: [{ role: "user", content: question }],
  });
  return { answer: result.text, sources: [...sources] };
}

export async function askStream(
  access: Access,
  { messages, threadId, workspace, abortController }: { messages: Array<UIMessage | ModelMessage>; threadId: string; workspace?: string; abortController: AbortController },
) {
  const adapter = await prepare(access, workspace);
  return chat({
    adapter,
    messages,
    threadId,
    systemPrompts: [ASK_SYSTEM_PROMPT],
    tools: [askRecallTool(access, workspace)],
    abortController,
  });
}
