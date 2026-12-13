import { invalid } from "./errors.ts";

/** Parses an ISO 8601 date or date-time. A date without a time means 00:00 UTC. */
export function parseIsoDate(value: string): number | null {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function requireIsoDate(value: string): number {
  const ms = parseIsoDate(value);
  if (ms === null) throw invalid(`"${value}" is not an ISO 8601 date`);
  return ms;
}
