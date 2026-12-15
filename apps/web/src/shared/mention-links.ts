/** The three link shapes an `@` pick writes into a question. Shared so the server can read what the dashboard wrote. */
export type MentionTarget =
  | { kind: "note"; noteId: string }
  | { kind: "container"; containerId: string }
  | { kind: "workspace"; slug: string };

export type MentionPart = string | { label: string; target: MentionTarget };

const MENTION_LINK =
  /\[((?:\\.|[^\]\\])*)\]\((?:\/notes\/(n_[0-9a-z]{22})|\/para\/((?:pj|ar|rs)_[0-9a-z]{22})|\/\?ws=([a-z0-9][a-z0-9-]{0,39}))\)/g;

/** A message split into plain text and the three link shapes a pick writes. Anything else stays text, links included. */
export function splitMentionLinks(text: string): MentionPart[] {
  const parts: MentionPart[] = [];
  let from = 0;
  for (const match of text.matchAll(MENTION_LINK)) {
    const [whole, label, noteId, containerId, slug] = match;
    if (match.index > from) parts.push(text.slice(from, match.index));
    const target: MentionTarget = noteId
      ? { kind: "note", noteId }
      : containerId
        ? { kind: "container", containerId }
        : { kind: "workspace", slug: slug! };
    parts.push({ label: label!.replace(/\\([\\[\]])/g, "$1"), target });
    from = match.index + whole.length;
  }
  if (from < text.length) parts.push(text.slice(from));
  return parts;
}


/** The text with each mention link shortened to its label, for a title that must read as plain text. */
export function withoutMentionLinks(text: string): string {
  return splitMentionLinks(text)
    .map((part) => (typeof part === "string" ? part : part.label))
    .join("");
}
