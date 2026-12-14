import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Spinner } from "@/components/ui/spinner";
import { workspacesQuery } from "@/lib/queries";
import { deleteIntegrationFn, listIntegrationsFn, pauseIntegrationFn, syncIntegrationFn } from "@/server/fns/integrations";
import { PROVIDER_LABEL } from "./add-integration";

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
              <div className="flex gap-2">
                <Button size="sm" variant="outline" disabled={syncing} onClick={() => sync.mutate(item.id)}>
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
