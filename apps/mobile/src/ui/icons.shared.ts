import type { AndroidSymbol, SFSymbol } from "expo-symbols";

/** Icons drawn inside content. */
export const symbols = {
  inbox: { ios: "tray.fill", android: "inbox" },
  project: { ios: "flag.fill", android: "flag" },
  area: { ios: "square.stack.3d.up.fill", android: "layers" },
  resource: { ios: "books.vertical.fill", android: "library_books" },
  all: { ios: "note.text", android: "notes" },
  note: { ios: "doc.text", android: "description" },
  taskOpen: { ios: "circle", android: "radio_button_unchecked" },
  taskDone: { ios: "checkmark.circle.fill", android: "check_circle" },
  chevron: { ios: "chevron.forward", android: "chevron_right" },
  suggestion: { ios: "sparkles", android: "auto_awesome" },
  waiting: { ios: "arrow.up.circle", android: "upload" },
  failed: { ios: "exclamationmark.triangle.fill", android: "error" },
  review: { ios: "calendar.badge.checkmark", android: "event_available" },
  link: { ios: "link", android: "link" },
  external: { ios: "arrow.up.right", android: "open_in_new" },
  add: { ios: "plus", android: "add" },
  search: { ios: "magnifyingglass", android: "search" },
  offline: { ios: "wifi.slash", android: "cloud_off" },
  empty: { ios: "tray", android: "inbox" },
} satisfies Record<string, { ios: SFSymbol; android: AndroidSymbol }>;

export type SymbolName = keyof typeof symbols;
