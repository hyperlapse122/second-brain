import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { MentionItem } from "@/lib/mention";
import { noteMentionItems } from "@/lib/mention-candidates";
import { mentionNotesQuery } from "@/lib/queries";

const DEBOUNCE_MS = 150;

/**
 * Notes for a mention menu, asked of the server once typing pauses. `onQueryChange` takes the hook's query, and a null
 * query (no menu) asks nothing. `pending` is true until the answer for the latest query is in.
 */
export function useMentionNotes({ workspace, exclude }: { workspace?: string; exclude?: string } = {}) {
  const [typed, setTyped] = useState<string | null>(null);
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    if (typed === null) {
      setSettled(null);
      return;
    }
    const timer = setTimeout(() => setSettled(typed), DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [typed]);

  const result = useQuery({
    ...mentionNotesQuery(settled ?? "", workspace),
    enabled: settled !== null,
    placeholderData: keepPreviousData,
  });
  const items = useMemo<MentionItem[]>(() => noteMentionItems(result.data ?? [], exclude), [result.data, exclude]);
  return { items, pending: typed !== null && (typed !== settled || result.isFetching), onQueryChange: setTyped };
}
