// Hermes has no Intl.RelativeTimeFormat, so the relative words are written here.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const dayNumber = (date: Date) => Math.round(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000);

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

const shortDate = (date: Date) => `${date.getMonth() + 1}월 ${date.getDate()}일 (${WEEKDAYS[date.getDay()]})`;

export const fullDate = (ms: number): string => {
  const date = new Date(ms);
  return `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일`;
};

const clock = (date: Date) => {
  const hours = date.getHours();
  return `${hours < 12 ? "오전" : "오후"} ${hours % 12 || 12}:${String(date.getMinutes()).padStart(2, "0")}`;
};

const dayWord = (days: number) => {
  if (days === 0) return "오늘";
  if (days === 1) return "내일";
  if (days === -1) return "어제";
  if (days === 2) return "모레";
  if (days === -2) return "그저께";
  return days > 0 ? `${days}일 후` : `${-days}일 전`;
};

export function formatDue(ms: number, now: number): string {
  const date = new Date(ms);
  const days = dayNumber(date) - dayNumber(new Date(now));
  if (days === 0) return `오늘 ${clock(date)}`;
  return Math.abs(days) <= 6 ? dayWord(days) : shortDate(date);
}

export function formatRelative(ms: number, now: number): string {
  const ago = now - ms;
  if (Math.abs(ago) < MINUTE) return "방금";
  if (ago > 0 && ago < HOUR) return `${Math.floor(ago / MINUTE)}분 전`;
  const days = dayNumber(new Date(ms)) - dayNumber(new Date(now));
  if (days === 0 && ago > 0) return `${Math.floor(ago / HOUR)}시간 전`;
  return Math.abs(days) < 7 ? dayWord(days) : shortDate(new Date(ms));
}

export function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes}B`;
  if (bytes < 1_000_000) return `${Math.round(bytes / 1000)}KB`;
  return `${(bytes / 1_000_000).toFixed(1)}MB`;
}

/** Text of a list row without the Markdown marks. */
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

/** A note's first line often repeats its title, which the screen already shows. */
export function bodyWithoutTitle(content: string, title: string): string {
  const [first = "", ...rest] = content.replace(/^\s+/, "").split("\n");
  return first.replace(/^#{1,6}\s+/, "").trim() === title.trim() ? rest.join("\n").replace(/^\s+/, "") : content;
}
