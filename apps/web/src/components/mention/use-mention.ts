import { useCallback, useEffect, useEffectEvent, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FocusEvent, KeyboardEvent, RefObject } from "react";
import {
  applyMentionPick,
  findMention,
  groupMentionItems,
  mentionKeyAction,
  mentionOptionId,
  type MentionGroup,
  type MentionItem,
  type MentionRange,
} from "@/lib/mention";

type Field = HTMLInputElement | HTMLTextAreaElement;

export interface UseMentionOptions {
  inputRef: RefObject<Field | null>;
  /** Every candidate this input offers. Workspaces and containers are matched here; notes arrive already matched. */
  items: readonly MentionItem[];
  /** True while notes are still on their way, so an empty list is not yet "nothing found". */
  pending?: boolean;
  onValueChange: (value: string) => void;
  /** What a pick means is the caller's. It returns the text to put where the token was, or null to drop the token. */
  onPick: (item: MentionItem, range: MentionRange) => string | null;
  /** The query being typed, or null while no menu is wanted, for a caller whose candidates come from the server. */
  onQueryChange?: (query: string | null) => void;
  /** The field's own keys: called for every key the menu did not take. */
  onKeyDown?: (event: KeyboardEvent<Field>) => void;
  /** The field's own blur, called after the menu has closed for it. */
  onBlur?: (event: FocusEvent<Field>) => void;
}

export interface UseMentionResult {
  /** The menu is showing, as a list of rows or as the "nothing found" line. */
  open: boolean;
  groups: MentionGroup[];
  /** Row highlighted, counted across every group. -1 when nothing is listed. */
  activeIndex: number;
  activeOptionId?: string;
  setActiveIndex: (index: number) => void;
  pick: (item: MentionItem) => void;
  listboxId: string;
  inputProps: {
    role: "combobox";
    onChange: (event: ChangeEvent<Field>) => void;
    onKeyDown: (event: KeyboardEvent<Field>) => void;
    onSelect: () => void;
    onBlur: (event: FocusEvent<Field>) => void;
    "aria-expanded": boolean;
    "aria-controls"?: string;
    "aria-activedescendant"?: string;
    "aria-autocomplete": "list";
  };
}

const sameRange = (a: MentionRange | null, b: MentionRange | null): boolean =>
  a === b || (a !== null && b !== null && a.start === b.start && a.end === b.end && a.query === b.query);

/**
 * The parts of an `@` mention menu that are not the text: the range being typed, the highlighted row, and the trigger
 * the owner dismissed. The caller owns the value and reads the caret from the field inside these handlers. The menu
 * follows the text while an IME composes, since Korean syllables compose almost continuously, but no key reaches it
 * until the composition ends.
 */
export function useMention({
  inputRef,
  items,
  pending = false,
  onValueChange,
  onPick,
  onQueryChange,
  onKeyDown,
  onBlur,
}: UseMentionOptions): UseMentionResult {
  const listboxId = `${useId()}listbox`;

  const [range, setRange] = useState<MentionRange | null>(null);
  // Escape keeps the typed text and closes the menu for this trigger until the owner leaves it.
  const [dismissedStart, setDismissedStart] = useState<number | null>(null);
  const caretAfterPick = useRef<number | null>(null);

  // The highlighted row belongs to the range it was set in, so a range with another start or query starts at the top.
  const rangeKey = range ? `${range.start}:${range.query}` : "";
  const [active, setActive] = useState({ key: rangeKey, index: 0 });
  if (active.key !== rangeKey) setActive({ key: rangeKey, index: 0 });
  const activeIndex = active.key === rangeKey ? active.index : 0;
  const setActiveIndex = useCallback((index: number) => setActive({ key: rangeKey, index }), [rangeKey]);

  const query = range?.query ?? null;
  const notifyQuery = useEffectEvent((value: string | null) => onQueryChange?.(value));
  useEffect(() => notifyQuery(query), [query]);

  const sync = useCallback(() => {
    const field = inputRef.current;
    const next = field ? findMention(field.value, field.selectionStart ?? field.value.length) : null;
    setRange((previous) => (sameRange(previous, next) ? previous : next));
    if (!next) setDismissedStart(null);
  }, [inputRef]);

  // The caret can only move once the caller's new value has reached the DOM, and it must move before the sync below
  // reads it.
  useEffect(() => {
    const caret = caretAfterPick.current;
    const field = inputRef.current;
    if (caret === null || !field) return;
    caretAfterPick.current = null;
    field.setSelectionRange(caret, caret);
  });

  // Every change to the text reaches the menu here, once the DOM holds the new value: typing, a pick, a form reset, an
  // IME commit. A caret move alone renders nothing, so `onSelect` calls `sync` too. It does nothing when the range it
  // finds is the range already known.
  useEffect(() => {
    const field = inputRef.current;
    if (!field || field.ownerDocument.activeElement !== field) {
      setRange(null);
      return;
    }
    sync();
  });

  const shown = range !== null && range.start !== dismissedStart;
  const groups = useMemo(() => (range ? groupMentionItems(items, range.query) : []), [items, range]);
  const rows = useMemo(() => groups.flatMap((group) => group.rows), [groups]);
  const activeIndexInRows = rows.length === 0 ? -1 : Math.min(activeIndex, rows.length - 1);
  const listed = shown && rows.length > 0;
  const open = shown && (listed || !pending);
  const activeOptionId = listed && activeIndexInRows >= 0 ? mentionOptionId(listboxId, activeIndexInRows) : undefined;

  const pick = useCallback(
    (item: MentionItem) => {
      const field = inputRef.current;
      if (!field || !range) return;
      const picked = applyMentionPick(field.value, range, onPick(item, range) ?? "");
      caretAfterPick.current = picked.caret;
      onValueChange(picked.text);
      setRange(null);
    },
    [inputRef, onPick, onValueChange, range],
  );

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<Field>) => {
      const action = open
        ? mentionKeyAction(
            {
              key: event.key,
              isComposing: event.nativeEvent.isComposing,
              keyCode: event.keyCode,
              metaKey: event.metaKey,
              ctrlKey: event.ctrlKey,
              altKey: event.altKey,
            },
            rows.length,
          )
        : null;
      if (action === "ime") return;
      if (!action) {
        onKeyDown?.(event);
        return;
      }
      event.preventDefault();
      switch (action) {
        case "next":
          setActiveIndex((activeIndexInRows + 1) % rows.length);
          return;
        case "previous":
          setActiveIndex((activeIndexInRows - 1 + rows.length) % rows.length);
          return;
        case "first":
          setActiveIndex(0);
          return;
        case "last":
          setActiveIndex(rows.length - 1);
          return;
        case "pick":
          pick(rows[activeIndexInRows]!.item);
          return;
        case "dismiss":
          // A form around the field may close on Escape too, and the menu is the nearer thing to close.
          event.stopPropagation();
          if (range) setDismissedStart(range.start);
          return;
      }
    },
    [activeIndexInRows, onKeyDown, open, pick, range, rows],
  );

  return {
    open,
    groups,
    activeIndex: activeIndexInRows,
    activeOptionId,
    listboxId,
    setActiveIndex,
    pick,
    inputProps: {
      role: "combobox",
      onChange: (event) => onValueChange(event.target.value),
      onKeyDown: handleKeyDown,
      onSelect: sync,
      onBlur: (event) => {
        if (range) setDismissedStart(range.start);
        onBlur?.(event);
      },
      "aria-expanded": listed,
      "aria-controls": listed ? listboxId : undefined,
      "aria-activedescendant": activeOptionId,
      "aria-autocomplete": "list",
    },
  };
}
