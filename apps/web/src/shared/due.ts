import { isCalendarSource } from "./enums.ts";

const DAY = 86_400_000;

/** How pressing a due date is. `neutral` is a date that asks for nothing now: a far one, or a calendar event that has started. */
export type DueState = "done" | "overdue" | "soon" | "neutral";

export function dueState({ dueAt, doneAt, source }: { dueAt: number; doneAt: number | null; source: string }, now: number): DueState {
  if (doneAt) return "done";
  if (dueAt < now) return isCalendarSource(source) ? "neutral" : "overdue";
  return dueAt - now < DAY ? "soon" : "neutral";
}
