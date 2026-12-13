import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { AppWindowIcon } from "lucide-react";
import { WorkspaceScopeList } from "@/components/ws-dot";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatFullDate } from "@/lib/format";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useWorkspaceScope } from "@/lib/workspace";
import { listConnectionsFn, revokeConnectionFn } from "@/server/fns/connections";

const connectionsQuery = () => queryOptions({ queryKey: ["connections"], queryFn: () => listConnectionsFn() });

export const Route = createFileRoute("/_app/settings/connections")({
  loader: ({ context }) => context.queryClient.ensureQueryData(connectionsQuery()),
  component: ConnectionsSettings,
});

function ConnectionsSettings() {
  const { data: connections } = useSuspenseQuery(connectionsQuery());
  const { wsById } = useWorkspaceScope();
  const revoke = useBrainMutation(revokeConnectionFn, {
    success: "연결을 끊었어요",
    errorTitle: "연결을 끊지 못했어요",
    invalidate: [["connections"]],
  });

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-10 p-4 md:p-6">
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold">연결된 앱</h2>
          <p className="text-sm text-muted-foreground">
            로그인과 동의를 거쳐 브레인에 연결한 에이전트와 앱이에요. 연결을 끊으면 바로 접근할 수 없고, 다시 연결할 때 동의를 새로 받아요.
          </p>
        </div>
        {connections.length === 0 ? (
          <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">아직 연결된 앱이 없어요.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {connections.map((c) => (
              <li key={c.clientId} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <AppWindowIcon className="size-4 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">{c.clientName}</span>
                    {c.canWrite ? null : <Badge variant="outline">읽기 전용</Badge>}
                  </span>
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <WorkspaceScopeList ids={c.workspaceIds} wsById={wsById} />
                    <span>· {formatFullDate(c.createdAt)} 연결</span>
                  </span>
                </div>
                <AlertDialog>
                  <AlertDialogTrigger render={<Button variant="ghost" size="sm" disabled={revoke.isPending} />}>연결 끊기</AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>“{c.clientName}” 연결을 끊을까요?</AlertDialogTitle>
                      <AlertDialogDescription>이 앱은 다음 요청부터 브레인에 접근할 수 없어요. 다시 쓰려면 처음부터 연결하고 동의해야 해요.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>취소</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={() => revoke.mutate({ clientId: c.clientId })}>
                        연결 끊기
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
