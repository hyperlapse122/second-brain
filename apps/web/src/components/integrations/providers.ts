import { BookOpenTextIcon, BriefcaseBusinessIcon, CalendarDaysIcon, GitPullRequestIcon, HardDriveIcon, MailIcon, type LucideIcon } from "lucide-react";
import type { DriveSource } from "@/shared/drive";
import type { IntegrationProvider } from "@/shared/enums";
import { EMPTY_GITHUB_SCOPE, githubScopeSchema, type GithubScope } from "../../shared/github.ts";

/** What a source needs to connect, which also decides the fields the add form shows. */
export type CredentialSpec =
  | { kind: "secret"; label: string; hint: string; placeholder?: string }
  /** Server, account and app password. */
  | { kind: "imap" }
  /** Microsoft Entra sign-in: no secret, only the tenant and app ids. `reads` says what the sign-in grants. */
  | { kind: "m365"; reads: string }
  /** Google sign-in with the deployed OAuth client: no secret, only which Drive files to mirror. */
  | { kind: "google" }
  /** GitHub sign-in with the deployed GitHub App: no secret, only what to mirror. */
  | { kind: "github" };

export interface ProviderSpec {
  label: string;
  description: string;
  icon: LucideIcon;
  credential: CredentialSpec;
}

/** Everything the UI knows about each source, so a new provider is one entry here and a compile error wherever else it is missing. */
export const PROVIDERS: Record<IntegrationProvider, ProviderSpec> = {
  notion: {
    label: "Notion",
    description: "Notion 페이지를 노트로 가져와요.",
    icon: BookOpenTextIcon,
    credential: { kind: "secret", label: "내부 통합 토큰", hint: "Notion 설정에서 만든 내부 통합의 토큰이에요. 가져올 페이지를 통합에 공유하세요." },
  },
  ical: {
    label: "캘린더 (iCal)",
    description: "캘린더 일정을 노트로 가져와요.",
    icon: CalendarDaysIcon,
    credential: { kind: "secret", label: "비공개 iCal 주소", hint: "Google, Outlook, iCloud의 비공개 iCal 주소(https:// 또는 webcal://)예요.", placeholder: "https://…/basic.ics" },
  },
  imap: {
    label: "이메일 (IMAP)",
    description: "Gmail, iCloud 같은 메일함의 메일을 가져와요.",
    icon: MailIcon,
    credential: { kind: "imap" },
  },
  m365: {
    label: "Microsoft 365",
    description: "한 번 로그인하면 Outlook 메일, Teams 채팅, 일정을 함께 가져와요.",
    icon: BriefcaseBusinessIcon,
    credential: { kind: "m365", reads: "메일 (Mail.Read), Teams 채팅 (Chat.Read), 일정 (Calendars.Read), 링크된 파일 (Files.Read.All)" },
  },
  google: {
    label: "Google Drive",
    description: "공유받은 파일이나 고른 폴더·공유 드라이브의 문서, 스프레드시트, 파일을 노트로 가져와 최신으로 유지해요.",
    icon: HardDriveIcon,
    credential: { kind: "google" },
  },
  github: {
    label: "GitHub",
    description: "나와 관련된 이슈, PR과 리뷰, 토론을 노트로 가져와 최신으로 유지해요.",
    icon: GitPullRequestIcon,
    credential: { kind: "github" },
  },
};

/**
 * What the add form has typed so far: only the fields of the credential kind in play, plus the copy that kind needs, so
 * a secret typed for one source cannot travel to another and the fields never see a spec of another kind.
 */
export type CredentialValues =
  | { kind: "secret"; spec: Extract<CredentialSpec, { kind: "secret" }>; secret: string }
  | { kind: "imap"; host: string; username: string; secret: string }
  | { kind: "m365"; reads: string; tenantId: string; clientId: string }
  | { kind: "google"; sources: DriveSource[] }
  | { kind: "github"; scope: GithubScope };

/** The blank form for a credential kind: what the form shows when the provider is picked, and what it is reset to. */
export function emptyCredentials(spec: CredentialSpec): CredentialValues {
  switch (spec.kind) {
    case "secret":
      return { kind: "secret", spec, secret: "" };
    case "imap":
      return { kind: "imap", host: "imap.gmail.com", username: "", secret: "" };
    case "m365":
      return { kind: "m365", reads: spec.reads, tenantId: "", clientId: "" };
    case "google":
      return { kind: "google", sources: [{ kind: "shared" }] };
    case "github":
      return { kind: "github", scope: EMPTY_GITHUB_SCOPE };
  }
}

/** Whether the form names everything its source cannot do without. The other fields are `required` inputs. */
export const isComplete = (values: CredentialValues) => values.kind !== "github" || githubScopeSchema.safeParse(values.scope).success;

/** The form before a provider is picked, and after one is saved or dropped: nothing typed. */
export const NO_CREDENTIALS = emptyCredentials({ kind: "secret", label: "", hint: "" });

/** The `secret` and `config` that `createIntegrationFn` takes. */
export function credentialPayload(values: CredentialValues): { secret: string; config: Record<string, unknown> } {
  switch (values.kind) {
    case "secret":
      return { secret: values.secret, config: {} };
    case "imap":
      return { secret: values.secret, config: { host: values.host, username: values.username } };
    case "m365":
      return { secret: "", config: { tenantId: values.tenantId, clientId: values.clientId } };
    case "google":
      return { secret: "", config: { sources: values.sources } };
    case "github":
      return { secret: "", config: { scope: values.scope } };
  }
}
