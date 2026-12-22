import { queryOptions, useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { FingerprintIcon, LaptopIcon, PlusIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { IntegrationOauthAlert, integrationOauthSearch } from "@/components/integrations/oauth-alert";
import { accountsQuery, ExternalAccounts } from "@/components/settings/external-accounts";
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
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { toast } from "@/components/ui/toast";
import { changePassword, type ChangePasswordResult } from "@/lib/auth-client";
import { formatFullDate, formatRelative } from "@/lib/format";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import type { RegisterPasskeyResult } from "@/lib/passkey";
import { deletePasskeyFn, getAccountFn, renamePasskeyFn, revokeOtherSessionsFn, revokeSessionFn, updateNameFn } from "@/server/fns/account";

const accountQuery = () => queryOptions({ queryKey: ["account"], queryFn: () => getAccountFn() });

export const Route = createFileRoute("/_app/settings/account")({
  validateSearch: integrationOauthSearch,
  loader: ({ context }) => Promise.all([context.queryClient.ensureQueryData(accountQuery()), context.queryClient.ensureQueryData(accountsQuery())]),
  component: AccountSettings,
});

const MIN_PASSWORD = 12;

function SectionHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="font-semibold">{title}</h2>
      {children ? <p className="text-sm text-muted-foreground">{children}</p> : null}
    </div>
  );
}

function AccountSettings() {
  const { oauth, integration } = Route.useSearch();
  return (
    <div className="grid gap-10">
      <IntegrationOauthAlert oauth={oauth} integration={integration} />
      <Profile />
      <Password />
      <Passkeys />
      <ExternalAccounts />
      <Sessions />
    </div>
  );
}

function Profile() {
  const { data: account } = useSuspenseQuery(accountQuery());
  const [name, setName] = useState(account.name);
  const mutation = useBrainMutation(updateNameFn, { success: "이름을 바꿨어요", errorTitle: "이름을 바꾸지 못했어요", invalidate: [["account"]] });
  const trimmed = name.trim();

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading title="계정" />
      <form
        className="rounded-xl border bg-card p-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (trimmed && trimmed !== account.name) mutation.mutate({ name: trimmed });
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="account-name">이름</FieldLabel>
            <div className="flex gap-2">
              <Input id="account-name" value={name} maxLength={80} autoComplete="name" onChange={(e) => setName(e.target.value)} />
              <Button type="submit" variant="outline" disabled={!trimmed || trimmed === account.name || mutation.isPending}>
                저장
              </Button>
            </div>
          </Field>
          <Field>
            <FieldLabel htmlFor="account-email">이메일</FieldLabel>
            <Input id="account-email" value={account.email} readOnly className="text-muted-foreground" />
            <FieldDescription>
              로그인 이메일은 배포 설정의 <code className="font-mono text-xs">OWNER_EMAIL</code>로 정해져서 여기서는 바꿀 수 없어요.
            </FieldDescription>
          </Field>
        </FieldGroup>
      </form>
    </section>
  );
}

const PASSWORD_ERROR: Record<Exclude<ChangePasswordResult, { ok: true }>["reason"], string> = {
  wrong: "현재 비밀번호가 맞지 않아요.",
  "too-short": `새 비밀번호는 ${MIN_PASSWORD}자 이상이어야 해요.`,
  "too-long": "새 비밀번호가 너무 길어요.",
  locked: "시도가 너무 많아요. 15분 뒤에 다시 시도해 주세요.",
  unavailable: "서버에 연결하지 못했어요. 잠시 뒤에 다시 시도해 주세요.",
};

function Password() {
  const { data: account } = useSuspenseQuery(accountQuery());
  const qc = useQueryClient();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [signOutOthers, setSignOutOthers] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mismatch = confirm.length > 0 && next !== confirm;
  const tooShort = next.length > 0 && next.length < MIN_PASSWORD;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!current || tooShort || mismatch || !next) return;
    setPending(true);
    setError(null);
    const result = await changePassword({ currentPassword: current, newPassword: next, revokeOtherSessions: signOutOthers });
    setPending(false);
    if (!result.ok) {
      setError(PASSWORD_ERROR[result.reason]);
      return;
    }
    setCurrent("");
    setNext("");
    setConfirm("");
    toast.add({ title: "비밀번호를 바꿨어요", description: signOutOthers ? "다른 기기는 몇 분 안에 로그아웃돼요." : undefined, timeout: 4000 });
    await qc.invalidateQueries({ queryKey: ["account"] });
  }

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading title="비밀번호">
        비밀번호를 잊었다면 배포 설정의 <code className="font-mono text-xs">OWNER_PASSWORD</code>를 새 값으로 바꿔 다시 배포하세요. 다음 로그인 때 그
        값으로 초기화되고, 모든 기기에서 로그아웃돼요.
      </SectionHeading>
      <form onSubmit={submit} className="rounded-xl border bg-card p-4">
        <FieldGroup>
          {/* Password managers file the new password under this username. */}
          <input type="email" autoComplete="username" value={account.email} readOnly hidden />
          <Field data-invalid={error ? true : undefined}>
            <FieldLabel htmlFor="current-password">현재 비밀번호</FieldLabel>
            <Input id="current-password" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            {error ? <FieldError>{error}</FieldError> : null}
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={tooShort ? true : undefined}>
              <FieldLabel htmlFor="new-password">새 비밀번호</FieldLabel>
              <Input id="new-password" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} aria-invalid={tooShort || undefined} />
              {tooShort ? <FieldError>{MIN_PASSWORD}자 이상 입력하세요.</FieldError> : <FieldDescription>{MIN_PASSWORD}자 이상</FieldDescription>}
            </Field>
            <Field data-invalid={mismatch ? true : undefined}>
              <FieldLabel htmlFor="confirm-password">새 비밀번호 확인</FieldLabel>
              <Input id="confirm-password" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} aria-invalid={mismatch || undefined} />
              {mismatch ? <FieldError>새 비밀번호와 같지 않아요.</FieldError> : null}
            </Field>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={signOutOthers} onCheckedChange={(v) => setSignOutOthers(Boolean(v))} />
              다른 기기에서 로그아웃
            </label>
            <Button type="submit" size="sm" disabled={pending || !current || !next || tooShort || next !== confirm}>
              {pending ? <Spinner data-icon="inline-start" /> : null}
              비밀번호 바꾸기
            </Button>
          </div>
        </FieldGroup>
      </form>
    </section>
  );
}

const REGISTER_ERROR: Record<Exclude<RegisterPasskeyResult, { ok: true }>["reason"], string | null> = {
  cancelled: null,
  "already-registered": "이 기기의 패스키는 이미 등록돼 있어요.",
  "stale-session": "보안을 위해 로그아웃했다가 다시 로그인한 뒤 등록해 주세요.",
  unavailable: "패스키를 등록하지 못했어요. 잠시 뒤에 다시 시도해 주세요.",
};

function Passkeys() {
  const { data: account } = useSuspenseQuery(accountQuery());
  const qc = useQueryClient();
  const [supported, setSupported] = useState<boolean | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const rename = useBrainMutation(renamePasskeyFn, { success: "이름을 바꿨어요", errorTitle: "이름을 바꾸지 못했어요", invalidate: [["account"]] });
  const remove = useBrainMutation(deletePasskeyFn, { success: "패스키를 삭제했어요", errorTitle: "삭제하지 못했어요", invalidate: [["account"]] });

  useEffect(() => {
    void import("@/lib/passkey").then(({ browserSupportsWebAuthn }) => setSupported(browserSupportsWebAuthn()));
  }, []);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setPending(true);
    const { registerPasskey } = await import("@/lib/passkey");
    const result = await registerPasskey(name.trim() || undefined);
    setPending(false);
    if (result.ok) {
      setName("");
      toast.add({ title: "패스키를 등록했어요", description: "이제 로그인 화면에서 패스키로 들어올 수 있어요.", type: "success", timeout: 4000 });
      await qc.invalidateQueries({ queryKey: ["account"] });
      return;
    }
    const message = REGISTER_ERROR[result.reason];
    if (message) toast.add({ title: "등록하지 못했어요", description: result.message ?? message, type: "error" });
  }

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading title="패스키">
        비밀번호 대신 지문, 얼굴, 기기 잠금으로 로그인해요. 패스키는 이 사이트 주소에 묶여서 피싱 사이트에서는 쓸 수 없어요.
      </SectionHeading>
      {account.passkeys.length === 0 ? (
        <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">아직 등록한 패스키가 없어요.</p>
      ) : (
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {account.passkeys.map((p) => {
            const label = p.name || p.provider || "이름 없는 패스키";
            return (
              <li key={p.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <FingerprintIcon className="size-4 text-muted-foreground" />
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <Input
                    aria-label="패스키 이름"
                    defaultValue={p.name ?? ""}
                    placeholder={p.provider ?? "이름 없는 패스키"}
                    maxLength={80}
                    className="h-8 max-w-64 font-medium"
                    onBlur={(e) => {
                      const next = e.target.value.trim();
                      if (next && next !== p.name) rename.mutate({ id: p.id, name: next });
                    }}
                  />
                  <span className="text-xs text-muted-foreground">
                    {[p.provider, p.backedUp ? "동기화됨" : "이 기기에만 있음", p.createdAt ? `${formatFullDate(p.createdAt)} 등록` : null].filter(Boolean).join(" · ")}
                  </span>
                </div>
                <AlertDialog>
                  <AlertDialogTrigger render={<Button variant="ghost" size="sm" disabled={remove.isPending} />}>삭제</AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>“{label}” 패스키를 삭제할까요?</AlertDialogTitle>
                      <AlertDialogDescription>
                        이 패스키로는 더 이상 로그인할 수 없어요. 기기나 비밀번호 관리자에 남은 항목은 직접 지워야 해요.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>취소</AlertDialogCancel>
                      <AlertDialogAction variant="destructive" onClick={() => remove.mutate({ id: p.id })}>
                        삭제
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </li>
            );
          })}
        </ul>
      )}
      <form onSubmit={add} className="flex flex-wrap items-end gap-2 rounded-xl border bg-card p-4">
        <Field className="min-w-48 flex-1">
          <FieldLabel htmlFor="passkey-name">새 패스키 이름</FieldLabel>
          <Input id="passkey-name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="예: 맥북 Touch ID" />
        </Field>
        <Button type="submit" size="sm" className="h-9" disabled={pending || supported === false}>
          {pending ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
          패스키 추가
        </Button>
        {supported === false ? <p className="w-full text-xs text-muted-foreground">이 브라우저는 패스키를 지원하지 않아요.</p> : null}
      </form>
    </section>
  );
}

function deviceLabel(userAgent: string | null): string {
  if (!userAgent) return "알 수 없는 기기";
  const browser = /Edg\//.test(userAgent)
    ? "Edge"
    : /Firefox\//.test(userAgent)
      ? "Firefox"
      : /Chrome\//.test(userAgent)
        ? "Chrome"
        : /Safari\//.test(userAgent)
          ? "Safari"
          : null;
  const os = /iPhone|iPad/.test(userAgent)
    ? "iOS"
    : /Android/.test(userAgent)
      ? "Android"
      : /Mac OS X/.test(userAgent)
        ? "macOS"
        : /Windows/.test(userAgent)
          ? "Windows"
          : /Linux/.test(userAgent)
            ? "Linux"
            : null;
  return [browser, os].filter(Boolean).join(" · ") || userAgent.slice(0, 40);
}

function Sessions() {
  const { data: account } = useSuspenseQuery(accountQuery());
  const revoke = useBrainMutation(revokeSessionFn, { success: "로그아웃시켰어요", errorTitle: "로그아웃시키지 못했어요", invalidate: [["account"]] });
  const revokeOthers = useBrainMutation(revokeOtherSessionsFn, {
    success: "다른 기기를 모두 로그아웃시켰어요",
    errorTitle: "로그아웃시키지 못했어요",
    invalidate: [["account"]],
  });
  const others = account.sessions.filter((s) => !s.current).length;

  return (
    <section className="flex flex-col gap-3">
      <SectionHeading title="로그인한 기기">대시보드에 로그인한 브라우저예요. 로그아웃시킨 기기는 몇 분 안에 접근이 끊겨요.</SectionHeading>
      <ul className="flex flex-col divide-y rounded-xl border bg-card">
        {account.sessions.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
            <LaptopIcon className="size-4 text-muted-foreground" />
            <div className="flex min-w-0 flex-1 flex-col">
              <span className="flex items-center gap-2">
                <span className="truncate text-sm font-medium" title={s.userAgent ?? undefined}>
                  {deviceLabel(s.userAgent)}
                </span>
                {s.current ? <Badge variant="outline">이 기기</Badge> : null}
              </span>
              <span className="text-xs text-muted-foreground">
                {[s.ipAddress, `${formatRelative(s.lastSeenAt)} 활동`, `${formatFullDate(s.createdAt)} 로그인`].filter(Boolean).join(" · ")}
              </span>
            </div>
            {s.current ? null : (
              <Button variant="ghost" size="sm" disabled={revoke.isPending} onClick={() => revoke.mutate({ id: s.id })}>
                로그아웃
              </Button>
            )}
          </li>
        ))}
      </ul>
      {others > 0 ? (
        <AlertDialog>
          <AlertDialogTrigger render={<Button variant="outline" size="sm" className="self-start" disabled={revokeOthers.isPending} />}>
            다른 기기 모두 로그아웃
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>다른 기기 {others}곳을 모두 로그아웃시킬까요?</AlertDialogTitle>
              <AlertDialogDescription>지금 쓰는 이 기기만 로그인 상태로 남아요. 에이전트 연결과 접근 토큰은 그대로예요.</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>취소</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => revokeOthers.mutate(undefined)}>
                모두 로그아웃
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </section>
  );
}
