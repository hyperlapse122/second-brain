import type { SymbolName } from "./icons";

export interface RowAction {
  label: string;
  icon: "sparkles" | "folder" | "trash";
  destructive?: boolean;
  run: () => void;
}

export interface RowProps {
  title: string;
  subtitle?: string | undefined;
  detail?: string | undefined;
  icon?: SymbolName;
  value?: string | undefined;
  chevron?: boolean;
  selected?: boolean | undefined;
  tone?: "text" | "accent" | "destructive";
  titleLines?: number;
  accessibilityHint?: string;
  onPress?: () => void;
  actions?: readonly RowAction[];
  task?: { done: boolean; toggle: () => void } | undefined;
}
