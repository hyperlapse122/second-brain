// The words apps/web uses. The server may name a value this build does not know, so each lookup falls back to it.

const table = (labels: Record<string, string>) => (value: string) => labels[value] ?? value;

export const kindLabel = table({
  note: "노트",
  idea: "아이디어",
  decision: "결정",
  preference: "선호",
  fact: "사실",
  task: "할 일",
  reference: "참고",
  journal: "일지",
  meeting: "회의",
  review: "리뷰",
  output: "결과물",
});

export const statusLabel = table({ canonical: "확정", draft: "초안", deprecated: "폐기" });

export const containerKindLabel = table({ project: "프로젝트", area: "영역", resource: "자료" });

export const linkLabel = table({ relates_to: "관련", supersedes: "대체함", duplicate_of: "중복", part_of: "일부", follows: "후속", contradicts: "상충" });

export const sourceLabel = table({
  web: "대시보드",
  mcp: "에이전트",
  api: "API",
  review: "주간 리뷰",
  email: "메일",
  notion: "Notion",
  ical: "캘린더",
  imap: "메일",
  m365: "메일",
  teams: "Teams",
  "outlook-calendar": "캘린더",
  google: "Google Drive",
  github: "GitHub",
  mobile: "모바일 앱",
  "ios-share": "공유",
  "android-share": "공유",
});
