import { createFileRoute, redirect, useNavigate } from "@tanstack/react-router";
import { FingerprintIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { signedOAuthQuery, signIn, type SignInResult } from "@/lib/auth-client";
import { searchSchema, str } from "@/lib/search";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { BrainMark } from "@/components/brain-mark";
import { getSession } from "@/server/fns/session";

function safeNext(next: string | undefined): string {
  return next && /^\/(?![/\\])/.test(next) ? next : "/";
}

export const Route = createFileRoute("/login")({
  validateSearch: searchSchema<{ next: string }>({ next: str }),
  beforeLoad: async ({ search, location }) => {
    // The router re-serializes repeated parameters, so the signed query itself is read from
    // window.location at submit time; this only decides whether the page serves an agent.
    const forAgent = location.searchStr.includes("sig=");
    if (!forAgent && (await getSession()).signedIn) throw redirect({ href: safeNext(search.next) });
    return { forAgent };
  },
  head: () => ({ meta: [{ title: "로그인 · 세컨드 브레인" }] }),
  component: LoginPage,
});

function LoginPage() {
  const { next } = Route.useSearch();
  const { forAgent } = Route.useRouteContext();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"password" | "passkey" | null>(null);

  async function finish(result: SignInResult, wrong: string) {
    if (result.ok) {
      if (result.continueTo) window.location.assign(result.continueTo);
      else await navigate({ href: safeNext(next), replace: true });
      return;
    }
    setPending(null);
    setError(
      result.reason === "locked"
        ? "시도가 너무 많아요. 15분 뒤에 다시 시도해 주세요."
        : result.reason === "wrong"
          ? wrong
          : "서버에 연결하지 못했어요. 잠시 뒤에 다시 시도해 주세요.",
    );
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!email || !password) return;
    setPending("password");
    setError(null);
    await finish(await signIn({ email, password, oauthQuery: signedOAuthQuery(window.location.search) }), "이메일이나 비밀번호가 맞지 않아요.");
  }

  async function passkey(autoFill: boolean) {
    const { signInWithPasskey } = await import("@/lib/passkey");
    if (!autoFill) {
      setPending("passkey");
      setError(null);
    }
    const result = await signInWithPasskey({ autoFill, oauthQuery: signedOAuthQuery(window.location.search) });
    if (!result.ok && result.reason === "cancelled") {
      if (!autoFill) setPending(null);
      return;
    }
    if (autoFill) setPending("passkey");
    await finish(result, "등록된 패스키가 아니에요. 비밀번호로 로그인해 주세요.");
  }

  // Conditional UI: saved passkeys appear in the email field's autofill list.
  useEffect(() => {
    void passkey(true);
  }, []);

  return (
    <main className="grid min-h-dvh place-items-center px-6">
      <form onSubmit={submit} className="flex w-full max-w-xs flex-col gap-8">
        <div className="flex flex-col items-start gap-4">
          <BrainMark className="size-9 text-ws" />
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold">세컨드 브레인</h1>
            <p className="text-sm text-muted-foreground">
              {forAgent ? "에이전트가 연결을 요청했어요. 로그인하면 허용할 범위를 고를 수 있어요." : "기록하고, 정리하고, 다시 꺼내 쓰는 곳."}
            </p>
          </div>
        </div>
        <FieldGroup>
          <Field data-invalid={error ? true : undefined}>
            <FieldLabel htmlFor="email">이메일</FieldLabel>
            <Input
              id="email"
              type="email"
              autoComplete="username webauthn"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              aria-invalid={error ? true : undefined}
            />
          </Field>
          <Field data-invalid={error ? true : undefined}>
            <FieldLabel htmlFor="password">비밀번호</FieldLabel>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={error ? true : undefined}
            />
            {error ? <FieldError>{error}</FieldError> : <FieldDescription>소유자 계정으로 들어갑니다.</FieldDescription>}
          </Field>
          <Button type="submit" disabled={pending !== null || !email || !password}>
            {pending === "password" ? <Spinner data-icon="inline-start" /> : null}
            들어가기
          </Button>
          <Button type="button" variant="outline" disabled={pending !== null} onClick={() => void passkey(false)}>
            {pending === "passkey" ? <Spinner data-icon="inline-start" /> : <FingerprintIcon data-icon="inline-start" />}
            패스키로 로그인
          </Button>
        </FieldGroup>
      </form>
    </main>
  );
}
