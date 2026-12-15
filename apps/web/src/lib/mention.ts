/**
 * The pure half of the `@` mention input: where the trigger sits, what a pick does to the text, which candidates
 * survive a query, how a mention reads as a link, and what a key does to the open menu. No React and no queries, so
 * every rule here is unit tested.
 */
export type MentionKind = "workspace" | "container" | "note";

/** One candidate. `kind` says both which group it sits in and what a pick of it means. */
export interface MentionItem {
  kind: MentionKind;
  id: string;
  label: string;
  /** "프로젝트" / "영역" / "노트", or the workspace a container lives in. */
  detail?: string;
  /** Workspace color, for the row's dot. */
  color?: string;
  /** The workspace a container or note lives in. */
  workspaceId?: string;
  /** A workspace's slug, which is what a link to it names. */
  slug?: string;
}

export interface MentionRange {
  /** Index of the "@". */
  start: number;
  /** Caret: one past the last query character. */
  end: number;
  query: string;
}

export const MAX_MENTION_QUERY = 40;

/** Rows are numbered across every group, so one index addresses the whole menu. */
export function mentionOptionId(listboxId: string, index: number): string {
  return `${listboxId}-option-${index}`;
}

/** "@" opens only at the start of the field or after whitespace or an opening bracket, never mid-word. */
const OPENERS = "([{";

const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";
const SYLLABLES_PER_INITIAL = 588;
const HANGUL_FIRST = 0xac00;
const HANGUL_LAST = 0xd7a3;
/** A query of compatibility jamo only, the Korean initials typed before picking a row. */
const INITIALS_ONLY = /^[ㄱ-ㅎㅏ-ㅣ]+$/;
const COMBINING = /[̀-ͯ]/g;
const ASCII_UPPER = /[A-Z]+/g;

/**
 * Casefolded and stripped of combining marks so "cafe" finds "Café". NFD splits Hangul syllables into jamo too, so the
 * form is recomposed before anything looks at it.
 */
function normalize(text: string): string {
  return text
    .normalize("NFD")
    .replace(COMBINING, "")
    .normalize("NFC")
    .replace(ASCII_UPPER, (letters) => letters.toLowerCase());
}

/** The initial consonant of a Hangul syllable; any other character stands for itself. */
function initialOf(character: string): string {
  const code = character.charCodeAt(0);
  if (code < HANGUL_FIRST || code > HANGUL_LAST) return character;
  return CHO.charAt(Math.floor((code - HANGUL_FIRST) / SYLLABLES_PER_INITIAL));
}

/** "ㅅㅂ" for 세컨드 브레인: one initial per word. */
function wordInitials(label: string): string {
  return label
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => initialOf(word.charAt(0)))
    .join("");
}

/** "ㅅㅋㄷㅂㄹㅇ" for 세컨드 브레인: one initial per syllable. */
function syllableInitials(label: string): string {
  return Array.from(label, initialOf).join("");
}

/** Prefix ranks above initials, initials above a substring anywhere; -1 means no match. */
function rankOf(label: string, query: string, initialsQuery: boolean): number {
  if (!query) return 0;
  const normalized = normalize(label);
  if (normalized.startsWith(query)) return 0;
  if (initialsQuery && (wordInitials(normalized).includes(query) || syllableInitials(normalized).includes(query))) return 1;
  if (normalized.includes(query)) return 2;
  return -1;
}

const GROUP_ORDER: readonly MentionKind[] = ["workspace", "container", "note"];

/**
 * The `@` being typed, or null. The query runs to the caret and may hold spaces, since Korean names do;
 * a newline, a leading space, or an over-long query means the owner moved on.
 */
export function findMention(text: string, caret: number): MentionRange | null {
  const end = Math.max(0, Math.min(caret, text.length));
  const start = text.lastIndexOf("@", end - 1);
  // lastIndexOf clamps a negative fromIndex to 0, so a caret in front of "@" still finds it.
  if (start < 0 || start >= end) return null;
  const before = text.charAt(start - 1);
  if (before && !/\s/.test(before) && !OPENERS.includes(before)) return null;
  const query = text.slice(start + 1, end);
  if (query.length > MAX_MENTION_QUERY || /[\r\n]/.test(query) || /^\s/.test(query)) return null;
  return { start, end, query };
}

/**
 * Replaces the token with `insert` and keeps the words either side apart with one space, then reports where the caret
 * goes. An empty insert drops the token, which is what a destination pick wants, and takes one of the spaces round it.
 */
export function applyMentionPick(text: string, range: MentionRange, insert: string): { text: string; caret: number } {
  const before = text.slice(0, range.start);
  const after = text.slice(range.end);
  if (!insert) {
    const rest = before === "" || /\s$/.test(before) ? after.replace(/^[ \t]/, "") : after;
    return { text: before + rest, caret: before.length };
  }
  const gap = after && !/^\s/.test(after) ? " " : "";
  return { text: before + insert + gap + after, caret: before.length + insert.length + gap.length };
}

/**
 * Workspaces and containers that match, best first inside each kind, at most `perGroup` per kind, in
 * workspace-container-note order. Notes arrive already matched, by title or content on the server, so they keep their
 * order and only the cap applies.
 */
export function groupMentionItems(
  items: readonly MentionItem[],
  query: string,
  perGroup = 6,
): Array<{ kind: MentionKind; items: MentionItem[] }> {
  const normalized = normalize(query);
  const initialsQuery = INITIALS_ONLY.test(normalized);
  const ranked = items
    .map((item, index) => ({ item, index, rank: item.kind === "note" ? 0 : rankOf(item.label, normalized, initialsQuery) }))
    .filter((row) => row.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  const groups: Array<{ kind: MentionKind; items: MentionItem[] }> = [];
  for (const kind of GROUP_ORDER) {
    const inKind = ranked.filter((row) => row.item.kind === kind).slice(0, perGroup);
    if (inKind.length > 0) groups.push({ kind, items: inKind.map((row) => row.item) });
  }
  return groups;
}

export type MentionKeyAction = "next" | "previous" | "first" | "last" | "pick" | "dismiss";

export interface MentionKeyEvent {
  key: string;
  /** `isComposing` of the native event; Safari reports the Enter that ends a composition as keyCode 229 instead. */
  isComposing: boolean;
  keyCode: number;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

/**
 * What a key does to an open menu, or null when the key is the field's own. The IME owns every key while it composes,
 * a shortcut such as ⌘Enter keeps working, and with no row to pick Enter and Tab are not the menu's.
 */
export function mentionKeyAction(event: MentionKeyEvent, rowCount: number): MentionKeyAction | null {
  if (event.isComposing || event.keyCode === 229) return null;
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  switch (event.key) {
    case "ArrowDown":
      return rowCount > 0 ? "next" : null;
    case "ArrowUp":
      return rowCount > 0 ? "previous" : null;
    case "Home":
      return rowCount > 0 ? "first" : null;
    case "End":
      return rowCount > 0 ? "last" : null;
    case "Enter":
    case "Tab":
      return rowCount > 0 ? "pick" : null;
    case "Escape":
      return "dismiss";
    default:
      return null;
  }
}

const escapeLabel = (label: string): string => label.replace(/[\\[\]]/g, "\\$&");

/** Where a mention points: a note, a PARA container, or a workspace's scope, each a route of the dashboard. */
function hrefOf(item: MentionItem): string {
  if (item.kind === "note") return `/notes/${item.id}`;
  if (item.kind === "container") return `/para/${item.id}`;
  return `/?ws=${item.slug}`;
}

/** The Markdown a pick writes into a body or a question: `[label](href)`, brackets in the label escaped. */
export function mentionLink(item: MentionItem): string {
  return `[${escapeLabel(item.label)}](${hrefOf(item)})`;
}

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

/**
 * The container an instruction only names: once every picked name still in the text is taken out nothing is left, and
 * exactly one container was picked. Anything else is something to tell the model.
 */
export function namedContainerOnly(instruction: string, picked: readonly Pick<MentionItem, "id" | "label">[]): string | null {
  const named = picked.filter((container) => instruction.includes(container.label));
  const rest = named.reduce((text, container) => text.split(container.label).join(" "), instruction);
  const ids = new Set(named.map((container) => container.id));
  return rest.trim() === "" && ids.size === 1 ? [...ids][0]! : null;
}
