import { router, useFocusEffect, useNavigation } from "expo-router";
import { createContext, use, useCallback, useRef } from "react";
import { useWindowDimensions } from "react-native";
import { handover, notesOnTop, WIDE_WIDTH } from "../core/handover";
import { createStore, useStore } from "../data/store";

export type Tab = "(today)" | "(notes)" | "(search)";

/** The tab whose stack a screen is in. The shared layout provides it. */
export const TabContext = createContext<Tab>("(today)");

const NOTE_ROUTE = "note/[id]";

/** The note each tab has open, kept while the width changes. */
const selectionStore = createStore<Partial<Record<Tab, string>>>({});

export const select = (tab: Tab, id: string) => selectionStore.set({ ...selectionStore.get(), [tab]: id });

export function useSelection(): string | null {
  const tab = use(TabContext);
  return useStore(selectionStore)[tab] ?? null;
}

export const useWide = () => useWindowDimensions().width >= WIDE_WIDTH;

export const pushNote = (id: string) => router.push({ pathname: "/note/[id]", params: { id } });

/** Shows a note where this width shows notes: beside the list, or on top of it. */
export function useOpenNote(): (id: string) => void {
  const tab = use(TabContext);
  const wide = useWide();
  return useCallback((id: string) => (wide ? select(tab, id) : pushNote(id)), [tab, wide]);
}

/** Keeps the open note through a fold or unfold. Both a list screen and a pushed note screen call it. */
export function useHandover(screen: { kind: "list" } | { kind: "note"; id: string }): void {
  const tab = use(TabContext);
  const wide = useWide();
  const selected = useSelection();
  const navigation = useNavigation();
  const lastWide = useRef<boolean | null>(null);
  const id = screen.kind === "note" ? screen.id : null;
  useFocusEffect(
    useCallback(() => {
      const result = handover({
        wide,
        lastWide: lastWide.current,
        screen: id === null ? { kind: "list", selected } : { kind: "note", id, notesOnTop: notesOnTop(navigation.getState()?.routes ?? [], NOTE_ROUTE) },
      });
      lastWide.current = wide;
      if (result.select) select(tab, result.select);
      if (result.dismiss) router.dismiss(result.dismiss);
      if (result.push) pushNote(result.push);
    }, [wide, id, selected, tab, navigation]),
  );
}
