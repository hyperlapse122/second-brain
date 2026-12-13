import { queryOptions, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { CheckIcon, CopyIcon, KeyRoundIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { SimpleSelect } from "@/components/simple-select";
import { WorkspaceScopeList, WsDot } from "@/components/ws-dot";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { formatRelative } from "@/lib/format";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useWorkspaceScope } from "@/lib/workspace";
import { createTokenFn, listTokensFn, revokeTokenFn } from "@/server/fns/tokens";

const tokensQuery = () => queryOptions({ queryKey: ["tokens"], queryFn: () => listTokensFn() });

export const Route = createFileRoute("/_app/settings/tokens")({
  loader: ({ context }) => context.queryClient.ensureQueryData(tokensQuery()),
  component: TokensSettings,
});

function TokensSettings() {
  const { data: tokens } = useSuspenseQuery(tokensQuery());
  const { wsById } = useWorkspaceScope();
  const revokeMutation = useBrainMutation(revokeTokenFn, { success: "토큰을 폐기했어요", errorTitle: "폐기하지 못했어요", invalidate: [["tokens"]] });
  const live = tokens.filter((t) => !t.revokedAt);
  const revoked = tokens.filter((t) => t.revokedAt);

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-10 p-4 md:p-6">
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold">접근 토큰</h2>
          <p className="text-sm text-muted-foreground">
            MCP 클라이언트, CLI, 단축어가 이 토큰으로 브레인에 접근해요. 토큰마다 볼 수 있는 워크스페이스를 정하세요.
          </p>
        </div>
        {live.length === 0 ? (
          <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">아직 만든 토큰이 없어요.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-xl border bg-card">
            {live.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <KeyRoundIcon className="size-4 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm font-medium">{t.name}</span>
                  <span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                    <WorkspaceScopeList ids={t.workspaceIds} wsById={wsById} />
                    <span>· {t.lastUsedAt ? `${formatRelative(t.lastUsedAt)} 사용` : "사용한 적 없음"}</span>
                  </span>
                </div>
                <AlertDialog>
                  <AlertDialogTrigger render={<Button variant="ghost" size="sm" />}>폐기</AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>“{t.name}” 토큰을 폐기할까요?</AlertDialogTitle>
                      <AlertDialogDescription>이 토큰을 쓰는 에이전트와 도구는 바로 접근할 수 없게 돼요. 되돌릴 수 없어요.</AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>취소</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={() => revokeMutation.mutate({ id: t.id })}>
                        폐기
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            ))}
          </ul>
        )}
        {revoked.length > 0 ? (
          <p className="text-xs text-muted-foreground">폐기한 토큰 {revoked.length}개는 기록으로만 남아 있어요.</p>
        ) : null}
      </section>
      <NewToken />
    </div>
  );
}

function NewToken() {
  const { workspaces } = useWorkspaceScope();
  const active = workspaces.filter((w) => w.status === "active");
  const [name, setName] = useState("");
  const [all, setAll] = useState(true);
  const [selected, setSelected] = useState<string[]>([]);
  const [defaultWs, setDefaultWs] = useState<string | null>(active[0]?.id ?? null);
  const [plaintext, setPlaintext] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const allowed = all ? active : active.filter((w) => selected.includes(w.id));
  const effectiveDefault = defaultWs && allowed.some((w) => w.id === defaultWs) ? defaultWs : (allowed[0]?.id ?? null);

  const mutation = useBrainMutation(createTokenFn, {
    errorTitle: "만들지 못했어요",
    invalidate: [["tokens"]],
    onSuccess: (result) => {
      setPlaintext(result.plaintext);
      setName("");
      setCopied(false);
    },
  });

  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-semibold">새 토큰</h2>
      {plaintext ? (
        <Alert>
          <KeyRoundIcon />
          <AlertTitle>지금 복사해 두세요. 이 화면을 벗어나면 다시 볼 수 없어요.</AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <code className="block w-full overflow-x-auto rounded-md bg-muted px-2 py-1.5 font-mono text-xs break-all text-foreground">{plaintext}</code>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={async () => {
                  await navigator.clipboard.writeText(plaintext);
                  setCopied(true);
                }}
              >
                {copied ? <CheckIcon data-icon="inline-start" /> : <CopyIcon data-icon="inline-start" />}
                {copied ? "복사했어요" : "복사"}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPlaintext(null)}>
                닫기
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      <form
        className="rounded-xl border bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && effectiveDefault) mutation.mutate({ name: name.trim(), workspaceIds: all ? null : selected, defaultWorkspaceId: effectiveDefault });
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="token-name">이름</FieldLabel>
            <Input id="token-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 노트북의 Claude Code" />
          </Field>
          <FieldSet>
            <FieldLegend variant="label">접근할 워크스페이스</FieldLegend>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={all} onCheckedChange={(v) => setAll(Boolean(v))} />
              전부 (나중에 만들 워크스페이스 포함)
            </label>
            {!all ? (
              <div className="flex flex-wrap gap-x-4 gap-y-2 pl-6">
                {active.map((w) => (
                  <label key={w.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={selected.includes(w.id)}
                      onCheckedChange={(v) => setSelected((s) => (v ? [...s, w.id] : s.filter((id) => id !== w.id)))}
                    />
                    <WsDot color={w.color} className="size-2" />
                    {w.name}
                  </label>
                ))}
              </div>
            ) : null}
          </FieldSet>
          <Field>
            <FieldLabel>기본 워크스페이스</FieldLabel>
            <SimpleSelect
              value={effectiveDefault}
              onChange={setDefaultWs}
              placeholder="고르세요"
              options={allowed.map((w) => ({ value: w.id, label: w.name, icon: <WsDot color={w.color} className="size-2" /> }))}
            />
          </Field>
          <div className="flex items-center justify-between gap-3">
            {!all && selected.length === 0 ? <Badge variant="outline">워크스페이스를 하나 이상 고르세요</Badge> : <span />}
            <Button type="submit" size="sm" disabled={!name.trim() || !effectiveDefault || (!all && selected.length === 0) || mutation.isPending}>
              <PlusIcon data-icon="inline-start" />
              토큰 만들기
            </Button>
          </div>
        </FieldGroup>
      </form>
    </section>
  );
}
