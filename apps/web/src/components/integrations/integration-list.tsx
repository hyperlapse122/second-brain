import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { deleteIntegrationFn, listIntegrationsFn, pauseIntegrationFn, startIntegrationLoginFn, syncIntegrationFn } from "@/server/fns/integrations";
import type { SettingsKey } from "@/server/integrations/settings-table";
import { needsSignin, usesAccountLogin } from "@/shared/enums";
import { ChatSettings } from "./chat-settings";
import { DriveSettings } from "./drive-settings";
import { GithubSettings } from "./github-settings";
import { MailSettings } from "./mail-settings";
import { PROVIDERS } from "./providers";

type Item = Awaited<ReturnType<typeof listIntegrationsFn>>[number];

/** The panel of each settings block, in the order a row shows them. A block of `SETTINGS` without a panel here does not compile. */
const PANELS: { [K in SettingsKey]: (item: Item, value: NonNullable<Item[K]>) => ReactNode } = {
  mail: (item, mail) => <MailSettings item={{ id: item.id, name: item.name, mail }} />,
  drive: (item, drive) => <DriveSettings item={{ id: item.id, drive }} />,
  github: (item, github) => <GithubSettings item={{ id: item.id, github }} />,
  chat: (item, chat) => <ChatSettings item={{ id: item.id, name: item.name, chat }} />,
};

function SettingsPanels({ item }: { item: Item }) {
  const panel = <K extends SettingsKey>(key: K) => {
    const value = item[key];
    return value ? <Fragment key={key}>{PANELS[key](item, value)}</Fragment> : null;
  };
  return (Object.keys(PANELS) as SettingsKey[]).map(panel);
}

const STATUS = { active: "정상", error: "오류", paused: "일시중지", signin: "로그인 필요" } as const;

/** The connections of one workspace. */
export function IntegrationList({ workspaceId }: { workspaceId: string }) {
  const queryClient = useQueryClient();
  const integrations = useQuery({ queryKey: ["integrations"], queryFn: () => listIntegrationsFn(), refetchInterval: 60_000 });
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["integrations"] });
    void queryClient.invalidateQueries({ queryKey: ["notes"] });
  };
  const sync = useMutation({ mutationFn: (id: string) => syncIntegrationFn({ data: { id } }), onSettled: refresh });
  const pause = useMutation({ mutationFn: (v: { id: string; paused: boolean }) => pauseIntegrationFn({ data: v }), onSettled: refresh });
  const login = useMutation({
    mutationFn: (id: string) => startIntegrationLoginFn({ data: { id } }),
    // The browser leaves for the provider's page and returns to the callback route.
    onSuccess: ({ authorizationUrl }) => window.location.assign(authorizationUrl),
  });
  const remove = useMutation({ mutationFn: (id: string) => deleteIntegrationFn({ data: { id } }), onSettled: refresh });
  const items = integrations.data?.filter((item) => item.workspaceId === workspaceId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>연결된 소스</CardTitle>
        <CardDescription>15분마다 자동으로 동기화하며, 한 번에 소량만 가져옵니다.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {integrations.isPending ? <Spinner /> : null}
        {items?.length === 0 ? <p className="text-sm text-muted-foreground">이 워크스페이스에는 아직 연결된 소스가 없어요.</p> : null}
        {items?.map((item) => {
          const syncing = sync.isPending && sync.variables === item.id;
          const result = sync.variables === item.id ? sync.data : undefined;
          return (
            <div key={item.id} className="grid gap-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{item.name}</span>
                <Badge variant="secondary">{PROVIDERS[item.provider].label}</Badge>
                <Badge variant={item.status === "error" ? "destructive" : "outline"}>{STATUS[item.status]}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {item.config.label ? `${String(item.config.label)} · ` : ""}
                {item.lastSyncedAt ? `마지막 동기화 ${new Date(item.lastSyncedAt).toLocaleString("ko-KR")}` : "아직 동기화 전"}
              </p>
              {item.lastError ? (
                <Alert variant="destructive">
                  <AlertDescription>{item.lastError}</AlertDescription>
                </Alert>
              ) : null}
              {result && !result.error ? (
                <p className="text-xs text-muted-foreground">추가 {result.created} · 수정 {result.updated} · 삭제 {result.removed}</p>
              ) : null}
              {login.error && login.variables === item.id ? (
                <Alert variant="destructive">
                  <AlertDescription>{login.error.message}</AlertDescription>
                </Alert>
              ) : null}
              <SettingsPanels item={item} />
              <div className="flex flex-wrap gap-2">
                {usesAccountLogin(item.provider) ? (
                  item.status === "signin" ? (
                    <Button size="sm" nativeButton={false} render={<Link to="/settings/account" />}>
                      설정 → 계정에서 로그인
                    </Button>
                  ) : null
                ) : needsSignin(item.provider) ? (
                  <Button size="sm" variant={item.status === "signin" ? "default" : "outline"} disabled={login.isPending && login.variables === item.id} onClick={() => login.mutate(item.id)}>
                    {login.isPending && login.variables === item.id ? <Spinner /> : null}
                    {item.status === "signin" ? "로그인" : "다시 로그인"}
                  </Button>
                ) : null}
                <Button size="sm" variant="outline" disabled={syncing || item.status === "signin"} onClick={() => sync.mutate(item.id)}>
                  {syncing ? <Spinner /> : null}
                  지금 동기화
                </Button>
                <Button size="sm" variant="outline" onClick={() => pause.mutate({ id: item.id, paused: item.status !== "paused" })}>
                  {item.status === "paused" ? "재개" : "일시중지"}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    if (confirm("연결을 삭제할까요? 이미 가져온 노트는 남습니다.")) remove.mutate(item.id);
                  }}
                >
                  연결 삭제
                </Button>
              </div>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}
