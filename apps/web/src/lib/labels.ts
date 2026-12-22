import type { ContainerKind, LinkType, NoteKind, NoteStatus, WorkspaceColor, WorkspaceKind } from "@/shared/enums";

export {
  CONTAINER_KINDS,
  LINK_TYPES,
  NOTE_KINDS,
  NOTE_STATUSES,
  WORKSPACE_COLORS,
  WORKSPACE_KINDS,
  type ContainerKind,
  type LinkType,
  type NoteKind,
  type NoteStatus,
  type WorkspaceColor,
  type WorkspaceKind,
} from "@/shared/enums";

export const NOTE_KIND_LABEL: Record<NoteKind, string> = {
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
};

export const NOTE_STATUS_LABEL: Record<NoteStatus, string> = { canonical: "확정", draft: "초안", deprecated: "폐기" };

export const CONTAINER_KIND_LABEL: Record<ContainerKind, string> = { project: "프로젝트", area: "영역", resource: "자료" };

export const WORKSPACE_KIND_LABEL: Record<WorkspaceKind, string> = { personal: "개인", work: "회사", client: "클라이언트", other: "기타" };

export const WORKSPACE_COLOR_LABEL: Record<WorkspaceColor, string> = {
  slate: "먹색",
  violet: "보라",
  blue: "파랑",
  teal: "청록",
  green: "초록",
  amber: "호박",
  orange: "주황",
  rose: "장미",
};

export const LINK_TYPE_LABEL: Record<LinkType, string> = {
  relates_to: "관련",
  supersedes: "대체함",
  duplicate_of: "중복",
  part_of: "일부",
  follows: "후속",
  contradicts: "상충",
};

export const EVENT_LABEL: Record<string, string> = {
  created: "작성",
  update: "수정",
  append: "덧붙임",
  move: "이동",
  resolve: "상태 변경",
  revert: "되돌림",
  trashed: "휴지통으로",
  trash: "휴지통으로",
  restored: "복원",
  linked: "연결",
};

const WEB_CLIENT_LABEL: Record<string, string> = { ask: "묻기", integrations: "연동", export: "가져오기" };
const SYSTEM_CLIENT_LABEL: Record<string, string> = { "weekly-review": "주간 리뷰", email: "메일" };

export function actorName(actor: string): string {
  const [channel, client] = actor.split(":", 2) as [string, string | undefined];
  if (channel === "web") return (client && WEB_CLIENT_LABEL[client]) ?? "대시보드";
  if (channel === "system") return (client && SYSTEM_CLIENT_LABEL[client]) ?? "자동";
  return client || channel.toUpperCase();
}

const SOURCE_LABEL: Record<string, string> = {
  web: "대시보드",
  mcp: "에이전트",
  api: "API",
  mobile: "모바일 앱",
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
};

export function sourceName(source: string): string {
  return SOURCE_LABEL[source] ?? source;
}
