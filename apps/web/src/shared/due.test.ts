import { expect, it } from "vitest";
import { dueState } from "./due.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

it.each([
  { source: "outlook-calendar", hours: -1, state: "neutral" },
  { source: "ical", hours: -48, state: "neutral" },
  { source: "outlook-calendar", hours: 1, state: "soon" },
  { source: "web", hours: -1, state: "overdue" },
  { source: "web", hours: 1, state: "soon" },
  { source: "web", hours: 48, state: "neutral" },
])("a $source note due in $hours hours is $state", ({ source, hours, state }) => {
  expect(dueState({ dueAt: NOW + hours * HOUR, doneAt: null, source }, NOW)).toBe(state);
});

it("a done note is done, however late", () => {
  expect(dueState({ dueAt: NOW - HOUR, doneAt: NOW, source: "web" }, NOW)).toBe("done");
});
