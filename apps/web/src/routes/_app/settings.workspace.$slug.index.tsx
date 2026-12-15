import { createFileRoute } from "@tanstack/react-router";
import { ArchiveIcon, ArchiveRestoreIcon } from "lucide-react";
import { ColorPicker } from "@/components/settings/color-picker";
import { SimpleSelect } from "@/components/simple-select";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldTitle } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { WORKSPACE_KIND_LABEL, WORKSPACE_KINDS, type WorkspaceKind } from "@/lib/labels";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { useWorkspaceBySlug } from "@/lib/workspace";
import { updateWorkspaceFn } from "@/server/fns/organize";

export const Route = createFileRoute("/_app/settings/workspace/$slug/")({ component: WorkspaceGeneral });

function WorkspaceGeneral() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  const mutation = useBrainMutation(updateWorkspaceFn, { errorTitle: "저장하지 못했어요", invalidate: [["workspaces"]] });
  const patch = (change: Parameters<typeof mutation.mutate>[0]["patch"]) => mutation.mutate({ id: workspace.id, patch: change });
  const archived = workspace.status === "archived";
  const locked = workspace.id === "ws_personal";

  return (
    <div className="grid gap-10">
      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">일반</h2>
        <div className="rounded-xl border bg-card p-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="ws-general-name">이름</FieldLabel>
              <Input
                key={workspace.id}
                id="ws-general-name"
                defaultValue={workspace.name}
                className="max-w-72"
                onBlur={(e) => {
                  const name = e.target.value.trim();
                  if (name && name !== workspace.name) patch({ name });
                }}
              />
              <FieldDescription>입력창을 벗어나면 저장돼요. 주소 이름 /{workspace.slug}은 바꿀 수 없어요.</FieldDescription>
            </Field>
            <Field>
              <FieldTitle>종류</FieldTitle>
              <SimpleSelect
                value={workspace.kind as WorkspaceKind}
                onChange={(kind) => kind && patch({ kind })}
                placeholder="종류"
                options={WORKSPACE_KINDS.map((k) => ({ value: k, label: WORKSPACE_KIND_LABEL[k] }))}
              />
            </Field>
            <Field>
              <FieldTitle>색</FieldTitle>
              <ColorPicker value={workspace.color} onChange={(color) => patch({ color })} />
            </Field>
          </FieldGroup>
        </div>
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">보관</h2>
        <p className="text-sm text-muted-foreground">
          {archived ? "보관한 워크스페이스예요. 다시 쓰려면 되살리세요." : "일이 끝났다면 보관하세요. 목록에서 빠지지만 검색은 돼요."}
          {locked ? " 개인 워크스페이스는 보관할 수 없어요." : null}
        </p>
        <div>
          <Button variant="outline" size="sm" disabled={locked} onClick={() => patch({ status: archived ? "active" : "archived" })}>
            {archived ? <ArchiveRestoreIcon data-icon="inline-start" /> : <ArchiveIcon data-icon="inline-start" />}
            {archived ? "되살리기" : "보관"}
          </Button>
        </div>
      </section>
    </div>
  );
}
