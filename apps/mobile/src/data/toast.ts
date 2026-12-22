import { createStore } from "./store";

export interface Toast {
  id: number;
  message: string;
  action?: { label: string; run: () => void };
}

export const toastStore = createStore<Toast | null>(null);

let next = 0;

export function showToast(message: string, action?: Toast["action"]): void {
  next += 1;
  toastStore.set({ id: next, message, ...(action ? { action } : {}) });
}

export const hideToast = () => toastStore.set(null);
