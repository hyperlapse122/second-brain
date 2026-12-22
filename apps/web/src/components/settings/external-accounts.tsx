import { queryOptions, useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { GitPullRequestIcon } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Spinner } from "@/components/ui/spinner";
import { WorkspaceScopeList } from "@/components/ws-dot";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useWorkspaceScope } from "@/lib/workspace";
import { disconnectAccountFn, listAccountsFn, startAccountLoginFn } from "@/server/fns/integrations";
import { ACCOUNT_PROVIDER_NAMES, type AccountProvider } from "@/shared/enums";

export const accountsQuery = () => queryOptions({ queryKey: ["accounts"], queryFn: () => listAccountsFn() });

type Account = Awaited<ReturnType<typeof listAccountsFn>>[number];

const STATUS = { active: "정상", signin: "로그인 필요" } as const;

/** The sign-ins the owner makes once and every workspace's connections read through. */
export function ExternalAccounts() {
  const { data: accounts } = useSuspenseQuery(accountsQuery());
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="font-semibold">외부 계정</h2>
        <p className="text-sm text-muted-foreground">한 번 로그인하면 모든 워크스페이스의 연결이 함께 써요. 무엇을 가져올지는 워크스페이스의 연동에서 정해요.</p>
      </div>
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {accounts.map((account) => (
          <AccountRow key={account.provider} account={account} />
        ))}
      </ul>
    </section>
  );
}

function AccountRow({ account }: { account: Account }) {
  const { wsById } = useWorkspaceScope();
  const name = ACCOUNT_PROVIDER_NAMES[account.provider];
  const login = useMutation({
    mutationFn: (provider: AccountProvider) => startAccountLoginFn({ data: { provider } }),
    // The browser leaves for the provider's page and returns to the callback route.
    onSuccess: ({ authorizationUrl }) => window.location.assign(authorizationUrl),
  });
  const disconnect = useBrainMutation(disconnectAccountFn, {
    success: "연결을 해제했어요",
    errorTitle: "연결을 해제하지 못했어요",
    invalidate: [["accounts"], ["integrations"]],
  });
  const users = account.workspaceIds.map((id) => wsById.get(id)?.name ?? id).join(", ");
  const starting = login.isPending || login.isSuccess;
  const signIn = () => login.mutate(account.provider);

  return (
    <li className="flex flex-col gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <GitPullRequestIcon aria-hidden="true" className="size-4 text-muted-foreground" />
        <div className="flex min-w-52 flex-1 flex-col gap-0.5">
          <span className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">{name}</span>
            <Badge variant="outline">{account.status ? STATUS[account.status] : "연결 안 됨"}</Badge>
            {account.account ? <span className="truncate text-sm text-muted-foreground">{account.account}</span> : null}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            {account.workspaceIds.length ? (
              <>
                <span>쓰는 워크스페이스</span>
                <WorkspaceScopeList ids={account.workspaceIds} wsById={wsById} />
              </>
            ) : (
              <span>아직 쓰는 워크스페이스가 없어요.</span>
            )}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {account.account ? (
            <Confirmed
              needed={account.workspaceIds.length > 0}
              label="다시 로그인"
              variant={account.status === "active" ? "outline" : "default"}
              pending={starting}
              title={`${name}에 다시 로그인할까요?`}
              description={`${users} 워크스페이스가 이 로그인을 함께 써요. 다른 계정으로 로그인하면 모두가 읽는 내용이 바뀌어요.`}
              onConfirm={signIn}
            />
          ) : (
            <Button size="sm" disabled={starting} onClick={signIn}>
              {starting ? <Spinner data-icon="inline-start" /> : null}
              로그인
            </Button>
          )}
          {account.status ? (
            <Confirmed
              needed={account.workspaceIds.length > 0}
              label="연결 해제"
              variant="ghost"
              destructive
              pending={disconnect.isPending}
              title={`${name} 연결을 해제할까요?`}
              description={`${users} 워크스페이스의 ${name} 연결이 동기화를 멈추고 로그인을 기다려요. 연결과 이미 만든 노트는 남아요.`}
              onConfirm={() => disconnect.mutate({ provider: account.provider })}
            />
          ) : null}
        </div>
      </div>
      {account.lastError ? (
        <Alert variant="destructive">
          <AlertDescription>{account.lastError}</AlertDescription>
        </Alert>
      ) : null}
      {login.error ? (
        <Alert variant="destructive">
          <AlertDescription>{login.error.message}</AlertDescription>
        </Alert>
      ) : null}
    </li>
  );
}

/** A button that asks first when `needed`, which is when what it does reaches other workspaces. */
function Confirmed(props: {
  needed: boolean;
  label: string;
  variant: "default" | "outline" | "ghost";
  destructive?: boolean;
  pending: boolean;
  title: string;
  description: string;
  onConfirm: () => void;
}) {
  const [open, setOpen] = useState(false);
  const content = (
    <>
      {props.pending ? <Spinner data-icon="inline-start" /> : null}
      {props.label}
    </>
  );
  if (!props.needed) {
    return (
      <Button size="sm" variant={props.variant} disabled={props.pending} onClick={props.onConfirm}>
        {content}
      </Button>
    );
  }
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<Button size="sm" variant={props.variant} disabled={props.pending} />}>{content}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{props.title}</AlertDialogTitle>
          <AlertDialogDescription>{props.description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>취소</AlertDialogCancel>
          <AlertDialogAction
            variant={props.destructive ? "destructive" : "default"}
            onClick={() => {
              setOpen(false);
              props.onConfirm();
            }}
          >
            {props.label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
