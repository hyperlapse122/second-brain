import type { ModelMessage } from "@tanstack/ai";
import { withoutMentionLinks } from "../../shared/mention-links.ts";

const MAX_TITLE = 80;

function firstUserText(message: ModelMessage): string | null {
  if (message.role !== "user") return null;
  if (typeof message.content === "string") return message.content;
  if (!Array.isArray(message.content)) return null;
  return message.content.flatMap((part) => (part.type === "text" ? [part.content] : [])).join(" ");
}

/** The title a conversation is listed under: the owner's first question, one line, 80 characters at most. */
export function titleFromMessages(messages: ReadonlyArray<ModelMessage>): string {
  for (const message of messages) {
    const text = firstUserText(message);
    if (text === null) continue;
    const title = withoutMentionLinks(text).replace(/\s+/g, " ").trim().slice(0, MAX_TITLE);
    // An empty first user turn is not a title; keep looking for one that says something.
    if (title) return title;
  }
  return "";
}
