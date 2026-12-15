import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { workspacesQuery } from "@/lib/queries";
import { createMcpServerFn, deleteMcpServerFn, getToolsStatusFn, inspectMcpServerFn, startMcpLoginFn, updateMcpServerFn } from "@/server/fns/tools";

const nativeSelectClass =
  "h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30";

const TOOLS_KEY = ["tools-status"] as const;

const REGISTRATION_HINT = {
  cimd: "서버가 이 대시보드의 클라이언트 메타데이터 문서(CIMD)로 Second Brain을 알아봐요.",
  dcr: "서버에 Second Brain을 동적 클라이언트 등록(DCR)으로 등록했어요.",
  none: "아직 로그인하지 않아 클라이언트를 정하지 않았어요.",
} as const;

type Status = Awaited<ReturnType<typeof getToolsStatusFn>>;
type Server = Status["servers"][number];
type ToolInfo = Awaited<ReturnType<typeof inspectMcpServerFn>>["tools"][number];

function useToolsStatus() {
  return useQuery({ queryKey: TOOLS_KEY, queryFn: () => getToolsStatusFn() });
}

export function IngestToolsStatus() {
  const status = useToolsStatus();
  const enabled = status.data?.servers.filter((s) => s.enabled && s.allowedTools.length > 0).length ?? 0;
  return (
    <Card>
      <CardHeader>
        <CardTitle>정리할 때 쓰는 도구</CardTitle>
        <CardDescription>
          기록을 정리할 때 AI가 링크를 열어 읽거나, 연결한 MCP 서버(GitLab 등)에서 관련 내용을 찾아 제목·태그·요약에 반영해요. Ask 채팅에서도 같은
          도구를 써요.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-2 text-sm">
        {status.isPending ? <Spinner /> : null}
        {status.data ? (
          <ul className="grid gap-1.5">
            <li className="flex items-center gap-2">
              <Badge variant={status.data.browser ? "secondary" : "outline"}>{status.data.browser ? "켜짐" : "꺼짐"}</Badge>
              웹 페이지 읽기 (Cloudflare Browser Run)
            </li>
            <li className="flex items-center gap-2">
              <Badge variant={enabled > 0 ? "secondary" : "outline"}>{enabled}개</Badge>
              사용 중인 MCP 서버
            </li>
            {!status.data.llm ? (
              <li>
                <Alert variant="destructive">
                  <AlertDescription>ANTHROPIC_API_KEY가 없어서 정리와 Ask가 꺼져 있어요.</AlertDescription>
                </Alert>
              </li>
            ) : null}
          </ul>
        ) : null}
        <p className="text-xs text-muted-foreground">
          기록에 적힌 주소나 사이트만 열어요. MCP 서버는 내 자격 증명으로 접속하므로 대시보드에서 직접 남긴 기록과 Ask 채팅에만 써요. 에이전트·토큰으로
          들어온 기록은 웹 페이지만 읽고, Notion·캘린더·메일처럼 연동으로 들어온 노트에는 도구를 쓰지 않아요(메일의 구독 해지 링크를 열지 않도록).
        </p>
      </CardContent>
    </Card>
  );
}

export function McpServerList() {
  const status = useToolsStatus();
  return (
    <Card>
      <CardHeader>
        <CardTitle>MCP 서버</CardTitle>
        <CardDescription>허용한 도구만 AI에게 보여요. 정리는 사람 없이 돌기 때문에 읽기 전용 도구만 허용하는 걸 권해요.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {status.isPending ? <Spinner /> : null}
        {status.data?.servers.length === 0 ? <p className="text-sm text-muted-foreground">아직 연결한 MCP 서버가 없어요.</p> : null}
        {status.data?.servers.map((server) => <ServerRow key={server.id} server={server} />)}
      </CardContent>
    </Card>
  );
}

function ServerRow({ server }: { server: Server }) {
  const queryClient = useQueryClient();
  const workspaces = useQuery(workspacesQuery());
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: TOOLS_KEY });
  const inspect = useMutation({
    mutationFn: () => inspectMcpServerFn({ data: { id: server.id } }),
    onSuccess: (result) => setTools(result.tools),
    onSettled: refresh,
  });
  const update = useMutation({
    mutationFn: (patch: { enabled?: boolean; allowedTools?: string[]; workspaces?: string[] | null }) => updateMcpServerFn({ data: { id: server.id, ...patch } }),
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: () => deleteMcpServerFn({ data: { id: server.id } }), onSettled: refresh });
  const login = useMutation({
    mutationFn: () => startMcpLoginFn({ data: { id: server.id } }),
    onSuccess: (result) => {
      if (result.authorizationUrl) window.location.assign(result.authorizationUrl);
      else void refresh();
    },
    // A failed start records lastError on the server; show it.
    onError: refresh,
  });

  const allowed = new Set(server.allowedTools);
  const toggleTool = (name: string, on: boolean) => {
    const next = new Set(allowed);
    if (on) next.add(name);
    else next.delete(name);
    update.mutate({ allowedTools: [...next] });
  };
  const scope = server.workspaceIds;
  const toggleWorkspace = (id: string, on: boolean) => {
    const all = workspaces.data?.map((w) => w.id) ?? [];
    const current = new Set(scope ?? all);
    if (on) current.add(id);
    else current.delete(id);
    update.mutate({ workspaces: current.size === all.length ? null : [...current] });
  };

  return (
    <div className="grid gap-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{server.name}</span>
        <Badge variant={server.enabled ? "secondary" : "outline"}>{server.enabled ? "사용 중" : "꺼짐"}</Badge>
        {server.authKind === "oauth" ? (
          <Badge variant="outline" title={REGISTRATION_HINT[server.clientRegistration ?? "none"]}>
            {server.clientRegistration ? `OAuth · ${server.clientRegistration.toUpperCase()}` : "OAuth"}
          </Badge>
        ) : null}
        {!server.authorized ? <Badge variant="destructive">로그인 필요</Badge> : server.lastError ? <Badge variant="destructive">오류</Badge> : null}
        <span className="text-xs text-muted-foreground">도구 {server.allowedTools.length}개 허용</span>
      </div>
      <p className="truncate text-xs text-muted-foreground">
        {server.url}
        {server.headerNames.length ? ` · 헤더 ${server.headerNames.join(", ")}` : ""}
      </p>
      {server.lastError ? (
        <Alert variant="destructive">
          <AlertDescription>{server.lastError}</AlertDescription>
        </Alert>
      ) : null}
      {login.error ? (
        <Alert variant="destructive">
          <AlertDescription>{login.error.message}</AlertDescription>
        </Alert>
      ) : null}

      <fieldset className="grid gap-1.5">
        <legend className="mb-1 text-xs font-semibold text-muted-foreground">쓸 워크스페이스</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {workspaces.data?.map((w) => (
            <label key={w.id} className="flex items-center gap-2 text-sm">
              <Checkbox checked={scope === null || scope.includes(w.id)} onCheckedChange={(on) => toggleWorkspace(w.id, on)} />
              {w.name}
            </label>
          ))}
        </div>
      </fieldset>

      {tools ? (
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 text-xs font-semibold text-muted-foreground">허용할 도구</legend>
          {tools.length === 0 ? <p className="text-xs text-muted-foreground">서버가 도구를 하나도 알려 주지 않았어요.</p> : null}
          <ul className="grid max-h-80 gap-1 overflow-y-auto pr-1">
            {tools.map((t) => (
              <li key={t.name}>
                <label className="flex items-start gap-2 rounded-md px-1 py-1 text-sm hover:bg-accent">
                  <Checkbox className="mt-0.5" checked={allowed.has(t.name)} onCheckedChange={(on) => toggleTool(t.name, on)} />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <code className="text-xs">{t.name}</code>
                      {t.readOnly ? <Badge variant="outline">읽기 전용</Badge> : <Badge variant="destructive">쓰기 가능할 수 있음</Badge>}
                    </span>
                    {t.description ? <span className="line-clamp-2 text-xs text-muted-foreground">{t.description}</span> : null}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {server.authKind === "oauth" ? (
          <Button size="sm" variant={server.authorized ? "outline" : "default"} disabled={login.isPending} onClick={() => login.mutate()}>
            {login.isPending ? <Spinner /> : null}
            {server.authorized ? "다시 로그인" : "로그인"}
          </Button>
        ) : null}
        <Button size="sm" variant="outline" disabled={inspect.isPending || !server.authorized} onClick={() => inspect.mutate()}>
          {inspect.isPending ? <Spinner /> : null}
          {tools ? "도구 다시 불러오기" : "도구 고르기"}
        </Button>
        <Button size="sm" variant="outline" onClick={() => update.mutate({ enabled: !server.enabled })}>
          {server.enabled ? "끄기" : "켜기"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            if (confirm(`${server.name} 서버를 삭제할까요? 이미 가져온 자료는 노트에 남아요.`)) remove.mutate();
          }}
        >
          삭제
        </Button>
      </div>
    </div>
  );
}

type AuthMode = "oauth" | "headers";

export function AddMcpServer() {
  const queryClient = useQueryClient();
  const [mode, setMode] = useState<AuthMode>("oauth");
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [scope, setScope] = useState("");
  const [headerName, setHeaderName] = useState("Authorization");
  const [headerValue, setHeaderValue] = useState("");
  const create = useMutation({
    mutationFn: () =>
      createMcpServerFn({
        data:
          mode === "oauth"
            ? { auth: "oauth", name, url, scope: scope.trim() || undefined }
            : { auth: "headers", name, url, headers: headerValue.trim() ? { [headerName.trim()]: headerValue.trim() } : {} },
      }),
    onSuccess: (result) => {
      if (result.authorizationUrl) {
        window.location.assign(result.authorizationUrl);
        return;
      }
      setName("");
      setUrl("");
      setHeaderValue("");
      void queryClient.invalidateQueries({ queryKey: TOOLS_KEY });
    },
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>MCP 서버 추가</CardTitle>
        <CardDescription>
          Streamable HTTP를 지원하는 원격 MCP 서버를 연결해요. 접속을 확인한 뒤 읽기 전용으로 표시된 도구만 먼저 허용해요.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4">
          <label className="grid gap-1.5 text-sm">
            인증 방식
            <select className={nativeSelectClass} value={mode} onChange={(e) => setMode(e.target.value as AuthMode)}>
              <option value="oauth">OAuth 로그인 (GitLab 등)</option>
              <option value="headers">헤더 토큰</option>
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
            <label className="grid gap-1.5 text-sm">
              이름
              <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="gitlab" maxLength={40} />
            </label>
            <label className="grid gap-1.5 text-sm">
              서버 주소
              <Input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://gitlab.example.com/api/v4/mcp" required />
            </label>
          </div>
          {mode === "oauth" ? (
            <>
              <label className="grid gap-1.5 text-sm">
                권한 범위 (선택)
                <Input value={scope} onChange={(e) => setScope(e.target.value)} placeholder="비워 두면 서버가 알려 준 범위를 써요. 예: mcp" />
              </label>
              <p className="text-xs text-muted-foreground">
                추가하면 서버의 로그인 화면으로 이동해요. 승인하고 돌아오면 연결이 끝나요. 토큰은 암호화해서 저장하고 만료되면 자동으로 갱신해요. 갱신이 안
                되면 이 목록에 &lsquo;로그인 필요&rsquo;로 표시돼요.
              </p>
            </>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-[10rem_1fr]">
                <label className="grid gap-1.5 text-sm">
                  인증 헤더
                  <Input value={headerName} onChange={(e) => setHeaderName(e.target.value)} placeholder="Authorization" />
                </label>
                <label className="grid gap-1.5 text-sm">
                  값 (선택)
                  <Input type="password" value={headerValue} onChange={(e) => setHeaderValue(e.target.value)} placeholder="Bearer glpat-…" autoComplete="off" />
                </label>
              </div>
              <p className="text-xs text-muted-foreground">
                값은 암호화해서 저장하고 다시 보여 주지 않아요. 토큰은 읽기 권한만 있는 걸로 만드세요. GitLab은 fine-grained 개인 액세스 토큰(MCP tool
                Execute 권한과 읽을 리소스의 Read 권한)만 받고, 기존 방식의 토큰은 거부해요.
              </p>
            </>
          )}
          {create.error ? (
            <Alert variant="destructive">
              <AlertDescription>{create.error.message}</AlertDescription>
            </Alert>
          ) : null}
          <div>
            <Button type="submit" disabled={create.isPending || !url.trim()}>
              {create.isPending ? <Spinner /> : null}
              {mode === "oauth" ? "추가하고 로그인" : "접속해 보고 추가"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
