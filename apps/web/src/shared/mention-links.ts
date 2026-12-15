/**
 * The one grammar of an `@` mention: a pick writes `[label](href)` and everything that reads a body or a question
 * (the question's display, Ask's title, the server's relations) reads it back here. Shared so the server and the
 * dashboard cannot disagree on what a link means. An image `![alt](href)` is a picture, never a mention.
 */

export type MentionTarget =
  | { kind: "note"; noteId: string }
  | { kind: "container"; containerId: string }
  | { kind: "workspace"; slug: string };

export type MentionPart = string | { label: string; target: MentionTarget };

const MENTION_LINK =
  /(?<!!)\[((?:\\.|[^\]\\])*)\]\((?:\/notes\/(n_[0-9a-z]{22})|\/para\/((?:pj|ar|rs)_[0-9a-z]{22})|\/\?ws=([a-z0-9][a-z0-9-]{0,39}))\)/g;

/** A candidate as far as its link goes: a note or a container by id, a workspace by slug. */
export type MentionLinkSource =
  | { kind: "note" | "container"; id: string; label: string }
  | { kind: "workspace"; slug: string; label: string };

const escapeLabel = (label: string): string => label.replace(/[\\[\]]/g, "\\$&");

const PATH = { note: "/notes", container: "/para" } as const;

function hrefOf(item: MentionLinkSource): string {
  return item.kind === "workspace" ? `/?ws=${item.slug}` : `${PATH[item.kind]}/${item.id}`;
}

/** The Markdown a pick writes into a body or a question: `[label](href)`, brackets in the label escaped. */
export function mentionLink(item: MentionLinkSource): string {
  return `[${escapeLabel(item.label)}](${hrefOf(item)})`;
}

/** A message split into plain text and the three link shapes a pick writes. Anything else stays text, links and images included. */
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

/** Ids of the notes a text mentions, deduplicated, in order of first appearance. */
export function noteRefIds(text: string): string[] {
  const ids = splitMentionLinks(text).flatMap((part) => (typeof part !== "string" && part.target.kind === "note" ? [part.target.noteId] : []));
  return [...new Set(ids)];
}
