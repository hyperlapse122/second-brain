const NOTE_LINK = /(?<!!)\[(?:\\.|[^\]\\])*\]\(\/notes\/(n_[0-9a-z]{22})\)/g;

/** Ids of the notes a Markdown body links to as `[label](/notes/<id>)`, in order of first appearance. */
export function noteRefIds(markdown: string): string[] {
  return [...new Set([...markdown.matchAll(NOTE_LINK)].map((match) => match[1]!))];
}
