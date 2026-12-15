import { useId } from "react";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { DriveSourcesEditor } from "./drive-sources-editor";
import type { CredentialSpec, CredentialValues } from "./providers";

/** The inputs for one credential kind. Adding a kind to `CredentialSpec` fails to compile here until it has its fields. */
export function CredentialFields({ spec, values, onChange }: { spec: CredentialSpec; values: CredentialValues; onChange: (next: CredentialValues) => void }) {
  const id = useId();
  switch (values.kind) {
    case "secret":
      if (spec.kind !== "secret") return null;
      return (
        <Field>
          <FieldLabel htmlFor={`${id}-secret`}>{spec.label}</FieldLabel>
          <Input id={`${id}-secret`} type="password" value={values.secret} onChange={(e) => onChange({ ...values, secret: e.target.value })} placeholder={spec.placeholder} autoComplete="off" required />
          <FieldDescription>{spec.hint}</FieldDescription>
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
      if (spec.kind !== "m365") return null;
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
            비밀 값은 필요 없어요. Entra 앱은 공용 클라이언트(PKCE)로 등록하세요. 연결한 뒤 목록에서 로그인하면 읽기 시작해요. 읽는 범위: {spec.reads}.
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
  }
}
