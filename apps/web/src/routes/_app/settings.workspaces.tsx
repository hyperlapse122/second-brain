import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { IntegrationOauthAlert, integrationOauthSearch } from "@/components/integrations/oauth-alert";
import { ColorPicker } from "@/components/settings/color-picker";
import { SimpleSelect } from "@/components/simple-select";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { WsDot } from "@/components/ws-dot";
import { WORKSPACE_KIND_LABEL, WORKSPACE_KINDS, type WorkspaceColor, type WorkspaceKind } from "@/lib/labels";
import { workspacesQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { cn } from "@/lib/utils";
import { createWorkspaceFn } from "@/server/fns/organize";

export const Route = createFileRoute("/_app/settings/workspaces")({
  validateSearch: integrationOauthSearch,
  loader: ({ context }) => context.queryClient.ensureQueryData(workspacesQuery()),
  component: WorkspacesSettings,
});

function slugify(name: string) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

function WorkspacesSettings() {
  const { data: workspaces } = useSuspenseQuery(workspacesQuery());
  const { oauth, integration } = Route.useSearch();

  return (
    <div className="grid gap-10">
      <IntegrationOauthAlert oauth={oauth} integration={integration} />
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold">워크스페이스 관리</h2>
          <p className="text-sm text-muted-foreground">
            서로 섞이면 안 되는 범위예요. 회사, 클라이언트, 개인처럼 나누고, 일이 끝나면 보관하세요. 보관해도 검색은 돼요. 이름, 색, 연동은 워크스페이스를 눌러 바꿔요.
          </p>
        </div>
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {workspaces.map((w) => (
            <li key={w.id} data-ws-color={w.color}>
              <Link
                to="/settings/workspace/$slug"
                params={{ slug: w.slug }}
                className={cn("flex items-center gap-3 px-4 py-3 transition-colors first:rounded-t-xl last:rounded-b-xl hover:bg-muted/50", w.status === "archived" && "opacity-70")}
              >
                <WsDot color={w.color} />
                <span className="font-medium">{w.name}</span>
                <span className="hidden text-xs text-muted-foreground sm:inline">/{w.slug}</span>
                {w.status === "archived" ? <Badge variant="outline">보관됨</Badge> : null}
                <span className="ml-auto text-xs text-muted-foreground tabular">노트 {w.noteCount}</span>
                <ChevronRightIcon aria-hidden="true" className="size-4 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <NewWorkspace />
    </div>
  );
}

function NewWorkspace() {
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [kind, setKind] = useState<WorkspaceKind>("work");
  const [color, setColor] = useState<WorkspaceColor>("blue");
  const finalSlug = slug || slugify(name);
  const mutation = useBrainMutation(createWorkspaceFn, {
    success: () => ({ title: "워크스페이스를 만들었어요", type: "success", timeout: 2500 }),
    errorTitle: "만들지 못했어요",
    invalidate: [["workspaces"]],
    onSuccess: (created) => {
      setName("");
      setSlug("");
      void navigate({ to: "/settings/workspace/$slug", params: { slug: created.slug } });
    },
  });

  return (
    <section data-ws-color={color} className="flex flex-col gap-3">
      <h2 className="font-semibold">새 워크스페이스</h2>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim() && finalSlug) mutation.mutate({ name: name.trim(), slug: finalSlug, kind, color });
        }}
        className="rounded-xl border bg-card p-4"
      >
        <FieldGroup>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="ws-name">이름</FieldLabel>
              <Input id="ws-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="예: A사" />
            </Field>
            <Field>
              <FieldLabel htmlFor="ws-slug">주소 이름</FieldLabel>
              <Input id="ws-slug" value={slug} onChange={(e) => setSlug(e.target.value.toLowerCase())} placeholder={slugify(name) || "company-a"} />
              <FieldDescription>영문 소문자, 숫자, 대시. 에이전트가 이 이름으로 불러요.</FieldDescription>
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <SimpleSelect
              value={kind}
              onChange={(k) => k && setKind(k)}
              placeholder="종류"
              options={WORKSPACE_KINDS.map((k) => ({ value: k, label: WORKSPACE_KIND_LABEL[k] }))}
            />
            <ColorPicker value={color} onChange={setColor} />
            <Button type="submit" size="sm" className="ml-auto" disabled={!name.trim() || !finalSlug || mutation.isPending}>
              <PlusIcon data-icon="inline-start" />
              만들기
            </Button>
          </div>
        </FieldGroup>
      </form>
    </section>
  );
}
