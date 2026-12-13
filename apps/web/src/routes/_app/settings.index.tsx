import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { SimpleSelect } from "@/components/simple-select";
import { WsDot } from "@/components/ws-dot";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { WORKSPACE_COLOR_LABEL, WORKSPACE_COLORS, WORKSPACE_KIND_LABEL, WORKSPACE_KINDS, type WorkspaceColor, type WorkspaceKind } from "@/lib/labels";
import { workspacesQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { cn } from "@/lib/utils";
import { createWorkspaceFn, updateWorkspaceFn } from "@/server/fns/organize";

export const Route = createFileRoute("/_app/settings/")({
  loader: ({ context }) => context.queryClient.ensureQueryData(workspacesQuery()),
  component: WorkspacesSettings,
});

function ColorPicker({ value, onChange }: { value: string; onChange: (c: WorkspaceColor) => void }) {
  return (
    <div role="radiogroup" aria-label="색" className="flex flex-wrap gap-1.5">
      {WORKSPACE_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          aria-label={WORKSPACE_COLOR_LABEL[c]}
          title={WORKSPACE_COLOR_LABEL[c]}
          onClick={() => onChange(c)}
          data-ws-color={c}
          className={cn(
            "grid size-6 place-items-center rounded-full transition-transform active:scale-95",
            value === c ? "ring-2 ring-ws ring-offset-2 ring-offset-background" : "hover:scale-110",
          )}
        >
          <span className="size-4 rounded-full bg-ws" />
        </button>
      ))}
    </div>
  );
}

function slugify(name: string) {
  return name.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

function WorkspacesSettings() {
  const { data: workspaces } = useSuspenseQuery(workspacesQuery());
  const mutation = useBrainMutation(updateWorkspaceFn, { errorTitle: "저장하지 못했어요", invalidate: [["workspaces"]] });

  return (
    <div className="mx-auto grid w-full max-w-3xl gap-10 p-4 md:p-6">
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="font-semibold">워크스페이스</h2>
          <p className="text-sm text-muted-foreground">
            서로 섞이면 안 되는 범위예요. 회사, 클라이언트, 개인처럼 나누고, 일이 끝나면 보관하세요. 보관해도 검색은 돼요.
          </p>
        </div>
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {workspaces.map((w) => (
            <li key={w.id} data-ws-color={w.color} className={cn("flex flex-col gap-3 px-4 py-4", w.status === "archived" && "opacity-70")}>
              <div className="flex items-center gap-3">
                <WsDot color={w.color} />
                <Input
                  aria-label="이름"
                  defaultValue={w.name}
                  className="h-8 max-w-56 font-medium"
                  onBlur={(e) => {
                    const name = e.target.value.trim();
                    if (name && name !== w.name) mutation.mutate({ id: w.id, patch: { name } });
                  }}
                />
                <span className="hidden text-xs text-muted-foreground sm:inline">/{w.slug}</span>
                {w.status === "archived" ? <Badge variant="outline">보관됨</Badge> : null}
                <span className="ml-auto text-xs text-muted-foreground tabular">노트 {w.noteCount}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={w.id === "ws_personal"}
                  onClick={() => mutation.mutate({ id: w.id, patch: { status: w.status === "active" ? "archived" : "active" } })}
                >
                  {w.status === "active" ? <ArchiveIcon data-icon="inline-start" /> : <ArchiveRestoreIcon data-icon="inline-start" />}
                  {w.status === "active" ? "보관" : "되살리기"}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-4 pl-5.5">
                <ColorPicker value={w.color} onChange={(color) => mutation.mutate({ id: w.id, patch: { color } })} />
                <SimpleSelect
                  value={w.kind as WorkspaceKind}
                  onChange={(kind) => kind && mutation.mutate({ id: w.id, patch: { kind } })}
                  placeholder="종류"
                  options={WORKSPACE_KINDS.map((k) => ({ value: k, label: WORKSPACE_KIND_LABEL[k] }))}
                />
              </div>
            </li>
          ))}
        </ul>
      </section>
      <NewWorkspace />
    </div>
  );
}

function NewWorkspace() {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [kind, setKind] = useState<WorkspaceKind>("work");
  const [color, setColor] = useState<WorkspaceColor>("blue");
  const finalSlug = slug || slugify(name);
  const mutation = useBrainMutation(createWorkspaceFn, {
    success: () => ({ title: "워크스페이스를 만들었어요", type: "success", timeout: 2500 }),
    errorTitle: "만들지 못했어요",
    invalidate: [["workspaces"]],
    onSuccess: () => {
      setName("");
      setSlug("");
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
