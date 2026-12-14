import type { ModelMessage } from "@tanstack/ai";

/**
 * Drops a trailing assistant turn whose tool calls never got a result, and everything after it.
 *
 * Approvals are not persisted, so a transcript saved on an approval interrupt ends with an assistant `toolCalls`
 * message that nothing will ever answer. Sent back to the model, that dangling `tool_use` is rejected; cut here.
 */
export function withoutPendingToolCall(messages: ReadonlyArray<ModelMessage>): Array<ModelMessage> {
  const kept = [...messages];
  for (;;) {
    const open = openTurnIndex(kept);
    if (open === undefined) return kept;
    kept.length = open;
  }
}

/** Index of the last assistant turn with tool calls, when some of them have no result after it. */
function openTurnIndex(messages: ReadonlyArray<ModelMessage>): number | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message?.role !== "assistant" || !message.toolCalls?.length) continue;
    const answered = new Set(messages.slice(index + 1).flatMap((later) => (later.role === "tool" && later.toolCallId ? [later.toolCallId] : [])));
    // The latest tool-calling assistant turn is the only one that can be open; an answered one means the tail is clean.
    return message.toolCalls.every((call) => answered.has(call.id)) ? undefined : index;
  }
  return undefined;
}
