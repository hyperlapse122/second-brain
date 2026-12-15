import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { isM365Provider, type IntegrationProvider } from "@/shared/enums";
import { createIntegrationFn } from "@/server/fns/integrations";
import { nativeSelectClass, TargetSelect, type Target } from "./target-select";

type Provider = IntegrationProvider;

export const PROVIDER_LABEL: Record<Provider, string> = { notion: "Notion", ical: "캘린더 (iCal)", imap: "이메일 (IMAP)", m365: "Microsoft 365 (Outlook)", teams: "Microsoft Teams (채팅)" };

const SECRET: Record<Provider, { label: string; hint: string; type: string }> = {
  notion: { label: "내부 통합 토큰", hint: "Notion 설정에서 만든 내부 통합의 토큰입니다. 가져올 페이지를 통합에 공유하세요.", type: "password" },
  ical: { label: "비공개 iCal 주소", hint: "Google, Outlook, iCloud의 비공개 iCal 주소(https:// 또는 webcal://)입니다.", type: "password" },
  imap: { label: "앱 비밀번호", hint: "Gmail 또는 iCloud 앱 비밀번호입니다. 계정 비밀번호를 넣지 마세요.", type: "password" },
  m365: { label: "", hint: "", type: "password" },
  teams: { label: "", hint: "", type: "password" },
};

export function AddIntegration({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient();
  const [provider, setProvider] = useState<Provider>("notion");
  const [name, setName] = useState("");
  const [secret, setSecret] = useState("");
  const [host, setHost] = useState("imap.gmail.com");
  const [username, setUsername] = useState("");
  const [tenantId, setTenantId] = useState("");
  const [clientId, setClientId] = useState("");
  const [target, setTarget] = useState<Target>({ workspaceId, containerId: null });

  const create = useMutation({
    mutationFn: () =>
      createIntegrationFn({
        data: {
          provider,
          name,
          workspace: target.workspaceId ?? "",
          container: target.containerId,
          secret,
          config: provider === "imap" ? { host, username } : isM365Provider(provider) ? { tenantId, clientId } : {},
        },
      }),
    onSuccess: () => {
      setSecret("");
      setName("");
      void queryClient.invalidateQueries({ queryKey: ["integrations"] });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>연결 추가</CardTitle>
        <CardDescription>각 연결은 하나의 워크스페이스로만 들어갑니다. 연결 전에 자격 증명을 실제로 확인합니다.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4">
          <label className="grid gap-1.5 text-sm">
            종류
            <select className={nativeSelectClass} value={provider} onChange={(e) => setProvider(e.target.value as Provider)}>
              {(Object.keys(PROVIDER_LABEL) as Provider[]).map((p) => (
                <option key={p} value={p}>{PROVIDER_LABEL[p]}</option>
              ))}
            </select>
          </label>
          <label className="grid gap-1.5 text-sm">
            이름 (선택)
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 회사 메일" />
          </label>
          {provider === "imap" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="grid gap-1.5 text-sm">
                서버
                <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="imap.gmail.com" required />
              </label>
              <label className="grid gap-1.5 text-sm">
                계정
                <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="me@example.com" autoComplete="off" required />
              </label>
            </div>
          ) : null}
          {isM365Provider(provider) ? (
            <>
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="grid gap-1.5 text-sm">
                  테넌트 ID
                  <Input value={tenantId} onChange={(e) => setTenantId(e.target.value)} placeholder="GUID 또는 contoso.onmicrosoft.com" autoComplete="off" required />
                </label>
                <label className="grid gap-1.5 text-sm">
                  클라이언트(앱) ID
                  <Input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="00000000-0000-0000-0000-000000000000" autoComplete="off" required />
                </label>
              </div>
              <p className="text-xs text-muted-foreground">
                비밀 값은 필요 없습니다. Entra 앱은 공용 클라이언트(PKCE)로 등록하세요. 연결한 뒤 목록에서 로그인하면 {provider === "teams" ? "Teams 채팅(Chat.Read)을" : "메일을"} 읽기 시작합니다.
              </p>
            </>
          ) : (
            <label className="grid gap-1.5 text-sm">
              {SECRET[provider].label}
              <Input type={SECRET[provider].type} value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" required />
              <span className="text-xs text-muted-foreground">{SECRET[provider].hint}</span>
            </label>
          )}
          <TargetSelect value={target} onChange={setTarget} />
          {create.error ? (
            <Alert variant="destructive">
              <AlertDescription>{create.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <div>
            <Button type="submit" disabled={create.isPending || !target.workspaceId}>
              {create.isPending ? <Spinner /> : null}
              {isM365Provider(provider) ? "연결" : "확인하고 연결"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
