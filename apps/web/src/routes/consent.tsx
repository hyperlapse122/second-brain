import { createFileRoute, redirect } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { BrainMark } from "@/components/brain-mark";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { decideConsent, getConsentRequest, type ConsentRequest, type ConsentWorkspace } from "@/server/auth/consent";

export const Route = createFileRoute("/consent")({
  // Rendered in the browser only: the signature covers the query exactly as better-auth wrote it,
  // and the router re-serializes repeated parameters, so the query is read from window.location.
  ssr: false,
  beforeLoad: () => ({ query: window.location.search.replace(/^\?/, "") }),
  loader: async ({ context }) => {
    const request = await getConsentRequest({ data: { query: context.query } });
    if (request.kind === "signin") throw redirect({ href: `/login?${context.query}` });
    return request;
  },
  head: () => ({ meta: [{ title: "에이전트 연결 · 세컨드 브레인" }, { name: "robots", content: "noindex" }] }),
  component: ConsentPage,
});

function ConsentPage() {
  const request = Route.useLoaderData();
  return (
    <main className="grid min-h-dvh place-items-center px-6 py-10">
      <div className="flex w-full max-w-md flex-col gap-6">
        <BrainMark className="size-9 text-ws" />
        {request.kind === "ask" ? (
          <ConsentForm request={request} />
        ) : (
          <div className="flex flex-col gap-2">
            <h1 className="text-xl font-semibold">이 연결 요청은 쓸 수 없어요</h1>
            <p className="text-sm text-muted-foreground">요청이 만료되었거나 앱을 확인하지 못했어요. 에이전트에서 다시 연결해 주세요.</p>
          </div>
        )}
      </div>
    </main>
  );
}

type Ask = Extract<ConsentRequest, { kind: "ask" }>;

function defaultWorkspace(spaces: ConsentWorkspace[]): string {
  const active = spaces.filter((w) => !w.archived);
  return active.find((w) => w.kind === "personal")?.id ?? active[0]?.id ?? "";
}

function ConsentForm({ request }: { request: Ask }) {
  const { query } = Route.useRouteContext();
  const decide = useServerFn(decideConsent);
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<string[]>(() => [defaultWorkspace(request.workspaces)].filter(Boolean));
  const [defaultId, setDefaultId] = useState(() => defaultWorkspace(request.workspaces));
  const [write, setWrite] = useState(request.wantsWrite);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<"allow" | "deny" | null>(null);

  const defaultChoices = request.workspaces.filter((w) => !w.archived && (all || picked.includes(w.id)));

  async function submit(accept: boolean) {
    setPending(accept ? "allow" : "deny");
    setError(null);
    const result = await decide({
      data: accept ? { query, accept, workspaceIds: all ? null : picked, defaultWorkspaceId: defaultId, write } : { query, accept },
    }).catch(() => ({ ok: false as const, message: "서버에 연결하지 못했어요. 잠시 뒤에 다시 시도해 주세요." }));
    if (result.ok) {
      window.location.assign(result.redirectTo);
      return;
    }
    setPending(null);
    setError(result.message);
  }

  function toggle(id: string, on: boolean) {
    const next = on ? [...picked, id] : picked.filter((p) => p !== id);
    setPicked(next);
    if (!next.includes(defaultId)) setDefaultId(request.workspaces.find((w) => next.includes(w.id) && !w.archived)?.id ?? "");
  }

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(true);
      }}
    >
      <div className="flex flex-col gap-2">
        <h1 className="text-xl font-semibold">{request.clientName}을(를) 연결할까요?</h1>
        <p className="text-sm text-muted-foreground">
          {request.publisher ? (
            <>
              <strong className="text-foreground">{request.publisher}</strong>에서 배포한 앱이에요.{" "}
            </>
          ) : (
            "스스로 등록한 앱이라 이름을 확인할 수 없어요. "
          )}
          허용하면 접근 권한이 <strong className="text-foreground">{request.redirectHost}</strong>(으)로 전달돼요.
        </p>
        {request.redirectIsLoopback ? (
          <p role="note" className="rounded-md bg-amber-500/10 px-3 py-2 text-sm text-amber-700 dark:text-amber-300">
            이 컴퓨터에서 실행 중인 앱으로 권한이 전달돼요. 방금 직접 연결을 시작한 경우에만 허용하세요.
          </p>
        ) : null}
      </div>

      <fieldset className="flex flex-col gap-2 border-t pt-4">
        <legend className="mb-2 text-sm font-medium">어떤 워크스페이스를 쓸 수 있나요?</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="access" className="mt-1" checked={all} onChange={() => setAll(true)} />
          <span>
            <strong>모든 워크스페이스</strong> (나중에 만들 워크스페이스 포함)
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="radio" name="access" className="mt-1" checked={!all} onChange={() => setAll(false)} />
          <strong>선택한 워크스페이스만</strong>
        </label>
        <div className="ml-6 flex flex-col gap-1">
          {request.workspaces.map((w) => (
            <label key={w.id} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                name="workspace"
                value={w.id}
                disabled={all}
                checked={all || picked.includes(w.id)}
                onChange={(e) => toggle(w.id, e.target.checked)}
              />
              <span>
                {w.name}{" "}
                <span className="text-muted-foreground">
                  {w.slug}
                  {w.archived ? " · 보관됨" : ""}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-2 border-t pt-4">
        <legend className="mb-2 text-sm font-medium">새 기억을 저장할 기본 워크스페이스</legend>
        <select
          aria-label="기본 워크스페이스"
          name="default"
          className="h-9 rounded-md border bg-background px-2 text-sm"
          value={defaultId}
          onChange={(e) => setDefaultId(e.target.value)}
        >
          {defaultChoices.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
      </fieldset>

      <fieldset className="flex flex-col gap-2 border-t pt-4">
        <legend className="mb-2 text-sm font-medium">무엇을 할 수 있나요?</legend>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked disabled />
          기억 읽기와 검색
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" name="write" checked={write} disabled={!request.wantsWrite} onChange={(e) => setWrite(e.target.checked)} />
          기억 저장, 수정, 삭제
        </label>
      </fieldset>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <div className="flex gap-2">
        <Button type="submit" disabled={pending !== null || !defaultId}>
          {pending === "allow" ? <Spinner data-icon="inline-start" /> : null}
          허용
        </Button>
        <Button type="button" variant="outline" disabled={pending !== null} onClick={() => void submit(false)}>
          {pending === "deny" ? <Spinner data-icon="inline-start" /> : null}
          거부
        </Button>
      </div>
    </form>
  );
}
