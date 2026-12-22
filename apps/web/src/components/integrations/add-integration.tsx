import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { SimpleSelect } from "@/components/simple-select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { WsDot } from "@/components/ws-dot";
import { containersQuery } from "@/lib/queries";
import { createIntegrationFn } from "@/server/fns/integrations";
import { INTEGRATION_PROVIDERS, needsSignin, type IntegrationProvider } from "@/shared/enums";
import { CredentialFields } from "./credential-fields";
import { credentialPayload, emptyCredentials, isComplete, NO_CREDENTIALS, PROVIDERS, type CredentialValues } from "./providers";


/** Two steps in one card: pick where to import from, then fill in what that source needs. The workspace comes from the page. */
export function AddIntegration({ workspace }: { workspace: { id: string; name: string; color: string } }) {
  const queryClient = useQueryClient();
  const [provider, setProvider] = useState<IntegrationProvider | null>(null);
  const [name, setName] = useState("");
  const [values, setValues] = useState<CredentialValues>(NO_CREDENTIALS);
  const [containerId, setContainerId] = useState<string | null>(null);
  const containers = useQuery(containersQuery({ workspace: workspace.id, status: "active" }));
  // Each step unmounts the other, so focus moves to the new step instead of falling to <body>. Not on first render.
  const stepRef = useRef<HTMLDivElement>(null);
  const stepChanged = useRef(false);
  useEffect(() => {
    if (!stepChanged.current) return;
    (stepRef.current?.querySelector<HTMLElement>("input") ?? stepRef.current?.querySelector<HTMLElement>("button"))?.focus();
  }, [provider]);

  const create = useMutation({
    mutationFn: (chosen: IntegrationProvider) =>
      createIntegrationFn({ data: { provider: chosen, name, workspace: workspace.id, container: containerId, ...credentialPayload(values) } }),
    onSuccess: () => {
      stepChanged.current = true;
      setProvider(null);
      setName("");
      setValues(NO_CREDENTIALS);
      setContainerId(null);
      void queryClient.invalidateQueries({ queryKey: ["integrations"] });
    },
  });

  const choose = (next: IntegrationProvider | null) => {
    create.reset();
    stepChanged.current = true;
    // A secret typed for one source must not travel to another.
    setValues(next ? emptyCredentials(PROVIDERS[next].credential) : NO_CREDENTIALS);
    setProvider(next);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (provider && isComplete(values)) create.mutate(provider);
  };

  const spec = provider ? PROVIDERS[provider] : null;
  const Icon = spec?.icon;

  return (
    <Card>
      <CardHeader>
        <CardTitle>연결 추가</CardTitle>
        <CardDescription>각 연결은 이 워크스페이스로만 들어가요. 연결하기 전에 자격 증명을 실제로 확인해요.</CardDescription>
      </CardHeader>
      <CardContent ref={stepRef}>
        {provider && spec && Icon ? (
          <form onSubmit={submit} className="grid gap-5">
            <div className="flex items-center gap-3 rounded-lg border bg-muted/40 p-3">
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <div className="grid min-w-0 gap-0.5">
                <span className="text-sm font-medium">{spec.label}</span>
                <span className="text-sm text-muted-foreground">{spec.description}</span>
              </div>
              <Button type="button" variant="ghost" size="sm" className="ml-auto shrink-0" onClick={() => choose(null)}>
                <ArrowLeftIcon data-icon="inline-start" />
                다른 종류 고르기
              </Button>
            </div>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="integration-name">이름 (선택)</FieldLabel>
                <Input id="integration-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: 회사 메일" />
              </Field>
              <CredentialFields values={values} onChange={setValues} />
              <Field>
                <FieldTitle>저장 위치</FieldTitle>
                <div className="flex flex-wrap items-center gap-2">
                  <span data-ws-color={workspace.color} className="inline-flex h-8 items-center gap-2 rounded-lg border bg-muted/50 px-2.5 text-sm">
                    <WsDot color={workspace.color} />
                    {workspace.name}
                  </span>
                  <span aria-hidden="true" className="text-muted-foreground">/</span>
                  <SimpleSelect
                    value={containerId}
                    onChange={setContainerId}
                    options={(containers.data ?? []).map((c) => ({ value: c.id, label: c.name }))}
                    placeholder="Inbox"
                    ariaLabel="컨테이너"
                  />
                </div>
                <FieldDescription>워크스페이스는 바꿀 수 없어요. 컨테이너를 고르지 않으면 Inbox에 쌓여요.</FieldDescription>
              </Field>
            </FieldGroup>
            {create.error ? (
              <Alert variant="destructive">
                <AlertDescription>{create.error.message}</AlertDescription>
              </Alert>
            ) : null}
            <div>
              <Button type="submit" disabled={create.isPending || !isComplete(values)}>
                {create.isPending ? <Spinner /> : null}
                {needsSignin(provider) ? "연결" : "확인하고 연결"}
              </Button>
            </div>
          </form>
        ) : (
          <div className="grid gap-3">
            <h3 className="text-sm font-medium">어디서 가져올까요?</h3>
            <ul aria-label="어디서 가져올까요?" className="grid gap-2 sm:grid-cols-2">
              {INTEGRATION_PROVIDERS.map((value) => {
                const { label, description, icon: TileIcon } = PROVIDERS[value];
                return (
                  <li key={value}>
                    <button
                      type="button"
                      onClick={() => choose(value)}
                      className="flex size-full gap-3 rounded-lg border bg-card p-3 text-left transition-colors outline-none hover:bg-muted/50 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <TileIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="grid min-w-0 gap-0.5">
                        <span className="text-sm font-medium">{label}</span>
                        <span className="text-sm leading-snug text-muted-foreground">{description}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
            {create.isSuccess ? <p className="text-sm text-muted-foreground">연결했어요. 위 목록에서 확인하세요.</p> : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
