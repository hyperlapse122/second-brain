import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type ReactElement } from "react";
import { AiEditBox } from "@/components/ai-edit-box";
import { SimpleSelect } from "@/components/simple-select";
import { WsDot } from "@/components/ws-dot";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { fromLocalInput, toLocalInput } from "@/lib/format";
import { CONTAINER_KIND_LABEL, CONTAINER_KINDS, type ContainerKind } from "@/lib/labels";
import { useWorkspaceScope } from "@/lib/workspace";
import { createContainerFn, updateContainerFn } from "@/server/fns/organize";

const KIND_HINT: Record<ContainerKind, string> = {
  project: "끝이 있는 일. 목표와 기한이 있어요.",
  area: "계속 책임지는 일. 건강, 팀, 재정처럼.",
  resource: "관심 있는 주제와 참고 자료.",
};

export interface ContainerDraft {
  id: string;
  workspaceId: string;
  kind: ContainerKind;
  name: string;
  description: string;
  outcome: string;
  deadlineAt: number | null;
}

export function ContainerFormDialog({
  trigger,
  initial,
  defaultKind = "project",
}: {
  trigger: ReactElement;
  initial?: ContainerDraft;
  defaultKind?: ContainerKind;
}) {
  const { workspaces, current } = useWorkspaceScope();
  const active = workspaces.filter((w) => w.status === "active");
  const [open, setOpen] = useState(false);
  const [workspaceId, setWorkspaceId] = useState(initial?.workspaceId ?? current?.id ?? active.find((w) => w.id === "ws_personal")?.id ?? active[0]?.id ?? "");
  const [kind, setKind] = useState<ContainerKind>(initial?.kind ?? defaultKind);
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [outcome, setOutcome] = useState(initial?.outcome ?? "");
  const [deadline, setDeadline] = useState(toLocalInput(initial?.deadlineAt).slice(0, 10));
  const qc = useQueryClient();
  const navigate = useNavigate();
  const create = useServerFn(createContainerFn);
  const update = useServerFn(updateContainerFn);

  const mutation = useMutation({
    mutationFn: async () => {
      const fields = {
        name: name.trim(),
        description: description.trim(),
        outcome: kind === "project" ? outcome.trim() : "",
        deadlineAt: kind === "project" ? fromLocalInput(deadline) : null,
      };
      if (initial) return update({ data: { id: initial.id, patch: { ...fields, kind } } });
      return create({ data: { workspace: workspaceId, kind, ...fields } });
    },
    onSuccess: async (row) => {
      setOpen(false);
      await Promise.all([qc.invalidateQueries({ queryKey: ["containers"] }), qc.invalidateQueries({ queryKey: ["container", row.id] })]);
      if (!initial) await navigate({ to: "/para/$containerId", params: { containerId: row.id } });
    },
    onError: (e) => toast.add({ title: "저장하지 못했어요", description: e.message, type: "error" }),
  });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={trigger} />
      <DialogContent className="sm:max-w-md">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (name.trim()) mutation.mutate();
          }}
          className="flex flex-col gap-5"
        >
          <DialogHeader>
            <DialogTitle>{initial ? "고치기" : `새 ${CONTAINER_KIND_LABEL[kind]}`}</DialogTitle>
            <DialogDescription>{KIND_HINT[kind]}</DialogDescription>
          </DialogHeader>
          <FieldGroup>
            {initial ? (
              <AiEditBox
                target="container"
                read={() => ({ name, description, outcome: kind === "project" ? outcome : "" })}
                apply={(patch) => {
                  if (patch.name !== undefined) setName(patch.name);
                  if (patch.description !== undefined) setDescription(patch.description);
                  if (patch.outcome !== undefined && kind === "project") setOutcome(patch.outcome);
                }}
                placeholder="AI에게 말하기 — 예: 구매를 마쳤으니 이름과 설명을 맞게 고쳐 줘"
              />
            ) : null}
            <ToggleGroup value={[kind]} onValueChange={(v) => v[0] && setKind(v[0] as ContainerKind)} variant="outline" size="sm">
              {CONTAINER_KINDS.map((k) => (
                <ToggleGroupItem key={k} value={k}>
                  {CONTAINER_KIND_LABEL[k]}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            {!initial ? (
              <Field>
                <FieldLabel>워크스페이스</FieldLabel>
                <SimpleSelect
                  size="default"
                  className="w-full"
                  value={workspaceId || null}
                  onChange={(v) => v && setWorkspaceId(v)}
                  placeholder="워크스페이스"
                  options={active.map((w) => ({ value: w.id, label: w.name, icon: <WsDot color={w.color} className="size-2" /> }))}
                />
              </Field>
            ) : null}
            <Field>
              <FieldLabel htmlFor="c-name">이름</FieldLabel>
              <Input id="c-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={120} />
            </Field>
            {kind === "project" ? (
              <>
                <Field>
                  <FieldLabel htmlFor="c-outcome">완료 기준</FieldLabel>
                  <Input id="c-outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)} placeholder="무엇이 되면 끝나나요?" />
                </Field>
                <Field>
                  <FieldLabel htmlFor="c-deadline">마감</FieldLabel>
                  <Input id="c-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
                  <FieldDescription>서울 시간 기준이에요.</FieldDescription>
                </Field>
              </>
            ) : null}
            <Field>
              <FieldLabel htmlFor="c-desc">설명</FieldLabel>
              <Textarea id="c-desc" value={description} onChange={(e) => setDescription(e.target.value)} className="min-h-16" />
            </Field>
          </FieldGroup>
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || mutation.isPending}>
              {mutation.isPending ? <Spinner data-icon="inline-start" /> : null}
              {initial ? "저장" : "만들기"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
