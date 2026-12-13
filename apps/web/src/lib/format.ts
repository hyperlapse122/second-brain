import { SEOUL_TIME_ZONE as TIME_ZONE, seoulDay, seoulMinute } from "@/shared/seoul";

const DAY = 86_400_000;

const dateFmt = new Intl.DateTimeFormat("ko-KR", { timeZone: TIME_ZONE, month: "long", day: "numeric", weekday: "short" });
const fullFmt = new Intl.DateTimeFormat("ko-KR", { timeZone: TIME_ZONE, year: "numeric", month: "long", day: "numeric" });
const timeFmt = new Intl.DateTimeFormat("ko-KR", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit" });
const stampFmt = new Intl.DateTimeFormat("ko-KR", {
  timeZone: TIME_ZONE,
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
const rtf = new Intl.RelativeTimeFormat("ko", { numeric: "auto" });

export function formatDate(ms: number): string {
  return dateFmt.format(ms);
}

export function formatFullDate(ms: number): string {
  return fullFmt.format(ms);
}

export function formatStamp(ms: number): string {
  return stampFmt.format(ms);
}

export function formatDue(ms: number, now = Date.now()): string {
  const diff = seoulDay(ms) - seoulDay(now);
  if (diff === 0) return `오늘 ${timeFmt.format(ms)}`;
  if (Math.abs(diff) <= 6) return rtf.format(diff, "day");
  return dateFmt.format(ms);
}

export function formatRelative(ms: number, now = Date.now()): string {
  const seconds = Math.round((ms - now) / 1000);
  const abs = Math.abs(seconds);
  if (abs < 60) return "방금";
  if (abs < 3600) return rtf.format(Math.round(seconds / 60), "minute");
  if (abs < DAY / 1000) return rtf.format(Math.round(seconds / 3600), "hour");
  const days = seoulDay(ms) - seoulDay(now);
  if (Math.abs(days) < 7) return rtf.format(days, "day");
  return dateFmt.format(ms);
}

export function toLocalInput(ms: number | null | undefined): string {
  if (!ms) return "";
  return seoulMinute(ms);
}

export function fromLocalInput(value: string): number | null {
  if (!value) return null;
  const withTime = value.length === 10 ? `${value}T09:00` : value;
  const ms = Date.parse(`${withTime}:00+09:00`);
  return Number.isNaN(ms) ? null : ms;
}

export function plainPreview(text: string): string {
  return text
    .replace(/\s?\[n_[0-9a-z]{22}\]/g, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function noteTitle(note: { title: string; content?: string; preview?: string }): string {
  if (note.title) return note.title;
  const body = (note.preview ?? note.content ?? "").trim();
  const firstLine = body.split("\n")[0] ?? "";
  return firstLine.replace(/^#+\s*/, "").slice(0, 80) || "제목 없음";
}

export function bodyWithoutTitle(note: { title: string; content: string }): string {
  if (note.title) return note.content;
  const content = note.content.trimStart();
  const end = content.indexOf("\n");
  const firstLine = end === -1 ? content : content.slice(0, end);
  if (firstLine.replace(/^#+\s*/, "").length > 80) return note.content;
  return end === -1 ? "" : content.slice(end + 1).trimStart();
}
