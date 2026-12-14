import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { workspacesQuery } from "@/lib/queries";
import { deleteIntegrationFn, listIntegrationsFn, pauseIntegrationFn, startM365LoginFn, syncIntegrationFn } from "@/server/fns/integrations";
import { isM365Provider } from "@/shared/enums";
import { PROVIDER_LABEL } from "./add-integration";
import { ChatSettings } from "./chat-settings";
import { MailSettings } from "./mail-settings";

const STATUS = { active: "정상", error: "오류", paused: "일시중지", signin: "로그인 필요" } as const;

export function IntegrationList() {
  const queryClient = useQueryClient();
  const integrations = useQuery({ queryKey: ["integrations"], queryFn: () => listIntegrationsFn(), refetchInterval: 60_000 });
  const workspaces = useQuery(workspacesQuery());
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["integrations"] });
    void queryClient.invalidateQueries({ queryKey: ["notes"] });
  };
  const sync = useMutation({ mutationFn: (id: string) => syncIntegrationFn({ data: { id } }), onSettled: refresh });
  const pause = useMutation({ mutationFn: (v: { id: string; paused: boolean }) => pauseIntegrationFn({ data: v }), onSettled: refresh });
  const login = useMutation({
    mutationFn: (id: string) => startM365LoginFn({ data: { id } }),
    // The browser leaves for Microsoft's page and returns to the callback route.
    onSuccess: ({ authorizationUrl }) => window.location.assign(authorizationUrl),
  });
  const remove = useMutation({ mutationFn: (id: string) => deleteIntegrationFn({ data: { id } }), onSettled: refresh });
  const workspaceName = (id: string) => workspaces.data?.find((w) => w.id === id)?.name ?? id;

  return (
    <Card>
      <CardHeader>
        <CardTitle>연결된 소스</CardTitle>
        <CardDescription>15분마다 자동으로 동기화하며, 한 번에 소량만 가져옵니다.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {integrations.isPending ? <Spinner /> : null}
        {integrations.data?.length === 0 ? <p className="text-sm text-muted-foreground">아직 연결된 소스가 없습니다.</p> : null}
        {integrations.data?.map((item) => {
          const syncing = sync.isPending && sync.variables === item.id;
          const result = sync.variables === item.id ? sync.data : undefined;
          return (
            <div key={item.id} className="grid gap-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{item.name}</span>
                <Badge variant="secondary">{PROVIDER_LABEL[item.provider]}</Badge>
                <Badge variant={item.status === "error" ? "destructive" : "outline"}>{STATUS[item.status]}</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {String(item.config.label ?? "")} → {workspaceName(item.workspaceId)} ·{" "}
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
              {item.mail ? <MailSettings key={item.id} item={{ id: item.id, name: item.name, mail: item.mail }} /> : null}
              {item.chat ? <ChatSettings key={item.id} item={{ id: item.id, name: item.name, chat: item.chat }} /> : null}
              <div className="flex flex-wrap gap-2">
                {isM365Provider(item.provider) ? (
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
