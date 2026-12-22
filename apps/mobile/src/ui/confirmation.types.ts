import type { ReactNode } from "react";

export interface ConfirmationPrompt {
  title: string;
  message: string;
  cancelLabel: string;
  confirmLabel: string;
  confirm: () => void;
}

export interface ConfirmationProps {
  prompt?: ConfirmationPrompt | null | undefined;
  onDismiss?: (() => void) | undefined;
  children: ReactNode;
}
