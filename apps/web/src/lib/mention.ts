/**
 * The pure half of the `@` mention input: where the trigger sits, what a pick does to the text, which candidates
 * survive a query, and what a key does to the open menu. No React and no queries, so every rule here is unit tested.
 */

interface MentionItemBase {
  id: string;
  label: string;
  /** "프로젝트" / "영역" / "노트", or the workspace a container lives in. */
  detail?: string;
}

/** One candidate. `kind` says both which group it sits in and what a pick of it means. */
export type MentionItem =
  | (MentionItemBase & {
      kind: "workspace";
      /** What a link to the workspace names. */
      slug: string;
      /** For the row's dot. */
      color: string;
    })
  | (MentionItemBase & { kind: "container"; workspaceId: string })
  | (MentionItemBase & { kind: "note"; workspaceId: string });

export type MentionKind = MentionItem["kind"];

export interface MentionRange {
  /** Index of the "@". */
  start: number;
  /** Caret: one past the last query character. */
  end: number;
  query: string;
}

export const MAX_MENTION_QUERY = 40;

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

/** A listed candidate with its place in the whole menu: rows are numbered across every group, so one index addresses them all. */
export interface MentionRow {
  item: MentionItem;
  index: number;
}

export interface MentionGroup {
  kind: MentionKind;
  rows: MentionRow[];
}

/**
 * Workspaces and containers that match, best first inside each kind, at most `perGroup` per kind, in
 * workspace-container-note order. Notes arrive already matched, by title or content on the server, so they keep their
 * order and only the cap applies.
 */
export function groupMentionItems(items: readonly MentionItem[], query: string, perGroup = 6): MentionGroup[] {
  const normalized = normalize(query);
  const initialsQuery = INITIALS_ONLY.test(normalized);
  const ranked = items
    .map((item, index) => ({ item, index, rank: item.kind === "note" ? 0 : rankOf(item.label, normalized, initialsQuery) }))
    .filter((row) => row.rank >= 0)
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  const groups: MentionGroup[] = [];
  let index = 0;
  for (const kind of GROUP_ORDER) {
    const inKind = ranked.filter((row) => row.item.kind === kind).slice(0, perGroup);
    if (inKind.length > 0) groups.push({ kind, rows: inKind.map((row) => ({ item: row.item, index: index++ })) });
  }
  return groups;
}

/** `ime` marks a key the IME owns: neither the menu nor the field's own handler may act on it. */
export type MentionKeyAction = "next" | "previous" | "first" | "last" | "pick" | "dismiss" | "ime";

export interface MentionKeyEvent {
  key: string;
  /** `isComposing` of the native event; Safari reports the Enter that ends a composition as keyCode 229 instead. */
  isComposing: boolean;
  keyCode: number;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
}

const ROW_KEY_ACTION: Partial<Record<string, MentionKeyAction>> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Home: "first",
  End: "last",
  Enter: "pick",
  Tab: "pick",
};

/**
 * What a key does to an open menu, or null when the key is the field's own. The IME owns every key while it composes
 * (`ime`), a shortcut such as ⌘Enter keeps working, and with no row to pick, only Escape is the menu's.
 */
export function mentionKeyAction(event: MentionKeyEvent, rowCount: number): MentionKeyAction | null {
  if (event.isComposing || event.keyCode === 229) return "ime";
  if (event.metaKey || event.ctrlKey || event.altKey) return null;
  if (event.key === "Escape") return "dismiss";
  if (rowCount === 0) return null;
  return ROW_KEY_ACTION[event.key] ?? null;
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
