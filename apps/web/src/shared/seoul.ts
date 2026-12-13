/** The owner lives in Asia/Seoul: UTC+9 all year, with no daylight saving time. */

export const SEOUL_TIME_ZONE = "Asia/Seoul";
const OFFSET_MS = 9 * 3_600_000;
const DAY_MS = 86_400_000;

/** Seoul wall-clock time as `YYYY-MM-DDTHH:MM`, the format of `<input type="datetime-local">`. */
export function seoulMinute(ms: number): string {
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 16);
}

export function seoulDate(ms: number): string {
  return seoulMinute(ms).slice(0, 10);
}

export function seoulDay(ms: number): number {
  return Math.floor((ms + OFFSET_MS) / DAY_MS);
}
