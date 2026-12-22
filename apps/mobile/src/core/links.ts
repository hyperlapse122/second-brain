const NOTE_ID = "n_[0-9a-z]{22}";
const CITATION = new RegExp(`\\[(${NOTE_ID})\\]`, "g");
const NOTE_PATH = new RegExp(`^/notes/(${NOTE_ID})/?(?:[?#].*)?$`);

/** Turns `[n_…]` citations into numbered links, as the web does. */
export function linkCitations(text: string): string {
  const cited: string[] = [];
  return text.replace(CITATION, (_match, id: string) => {
    let n = cited.indexOf(id);
    if (n === -1) n = cited.push(id) - 1;
    return `[[${n + 1}]](/notes/${id})`;
  });
}

export type LinkTarget = { type: "note"; id: string } | { type: "external"; url: string } | { type: "none" };

/** Where a link in a note body leads. Anything but a note, a web page, or a mail address does nothing. */
export function linkTarget(href: string, origin: string): LinkTarget {
  const path = href.startsWith(`${origin}/`) ? href.slice(origin.length) : href;
  const note = NOTE_PATH.exec(path);
  if (note) return { type: "note", id: note[1]! };
  return /^(https?:\/\/|mailto:)/i.test(href) ? { type: "external", url: href } : { type: "none" };
}
