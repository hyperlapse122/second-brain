import type { ReactNode } from "react";
import type { ConfirmationPrompt } from "./confirmation.types";

export interface Section<T> {
  key: string;
  title?: string;
  footer?: string;
  data: readonly T[];
}

export interface GroupedListProps<T> {
  sections: readonly Section<T>[];
  keyExtractor: (item: T) => string;
  renderRow: (item: T) => ReactNode;
  header?: string | null;
  onRefresh?: () => Promise<unknown>;
  nextPage?: { cursor: string; load: () => void; failed: boolean };
  loadingMore?: boolean;
  keyboardInsets?: boolean;
  confirmation?: ConfirmationPrompt | null;
  onDismissConfirmation?: () => void;
}
