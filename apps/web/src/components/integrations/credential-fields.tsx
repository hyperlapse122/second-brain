import { Link } from "@tanstack/react-router";
import { useId } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { DriveSourcesEditor } from "./drive-sources-editor";
import { GithubScopeEditor } from "./github-scope-editor";
import type { CredentialValues } from "./providers";

/** The inputs for one credential kind. Adding a kind to `CredentialValues` fails to compile here until it has its fields. */
export function CredentialFields({ values, onChange }: { values: CredentialValues; onChange: (next: CredentialValues) => void }) {
  const id = useId();
  switch (values.kind) {
    case "secret":
      return (
        <Field>
          <FieldLabel htmlFor={`${id}-secret`}>{values.spec.label}</FieldLabel>
          <Input id={`${id}-secret`} type="password" value={values.secret} onChange={(e) => onChange({ ...values, secret: e.target.value })} placeholder={values.spec.placeholder} autoComplete="off" required />
          <FieldDescription>{values.spec.hint}</FieldDescription>
        </Field>
      );
    case "imap":
      return (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-host`}>서버</FieldLabel>
              <Input id={`${id}-host`} value={values.host} onChange={(e) => onChange({ ...values, host: e.target.value })} placeholder="imap.gmail.com" required />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-username`}>계정</FieldLabel>
              <Input id={`${id}-username`} value={values.username} onChange={(e) => onChange({ ...values, username: e.target.value })} placeholder="me@example.com" autoComplete="off" required />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor={`${id}-secret`}>앱 비밀번호</FieldLabel>
            <Input id={`${id}-secret`} type="password" value={values.secret} onChange={(e) => onChange({ ...values, secret: e.target.value })} autoComplete="off" required />
            <FieldDescription>Gmail 또는 iCloud 앱 비밀번호예요. 계정 비밀번호를 넣지 마세요.</FieldDescription>
          </Field>
        </>
      );
    case "m365":
      return (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor={`${id}-tenant`}>테넌트 ID</FieldLabel>
              <Input id={`${id}-tenant`} value={values.tenantId} onChange={(e) => onChange({ ...values, tenantId: e.target.value })} placeholder="GUID 또는 contoso.onmicrosoft.com" autoComplete="off" required />
            </Field>
            <Field>
              <FieldLabel htmlFor={`${id}-client`}>클라이언트(앱) ID</FieldLabel>
              <Input id={`${id}-client`} value={values.clientId} onChange={(e) => onChange({ ...values, clientId: e.target.value })} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" required />
            </Field>
          </div>
          <p className="text-sm text-muted-foreground">
            비밀 값은 필요 없어요. Entra 앱은 공용 클라이언트(PKCE)로 등록하세요. 연결한 뒤 목록에서 로그인하면 읽기 시작해요. 읽는 범위: {values.reads}.
          </p>
        </>
      );
    case "google":
      return (
        <>
          <DriveSourcesEditor value={values.sources} onChange={(sources) => onChange({ ...values, sources })} />
          <p className="text-sm text-muted-foreground">비밀 값은 필요 없어요. 연결한 뒤 목록에서 로그인하면 Drive 읽기 전용 권한으로 가져오기 시작해요.</p>
        </>
      );
    case "github":
      return (
        <>
          <GithubScopeEditor value={values.scope} onChange={(scope) => onChange({ ...values, scope })} />
          <p className="text-sm text-muted-foreground">
            비밀 값은 필요 없어요. GitHub 로그인은{" "}
            <Link to="/settings/account" className="underline underline-offset-3 hover:text-foreground">
              설정 → 계정
            </Link>
            에서 한 번만 하면 모든 워크스페이스가 함께 써요. 읽기 전용으로 가져오고, 비공개 저장소는 GitHub에서 앱을 설치한 곳만 보여요.
          </p>
        </>
      );
  }
}
