import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { updateIntegrationFn } from "@/server/fns/integrations";
import { TriageFields, type TriageCopy, type TriageValue } from "./triage-fields";

type Mode = "model" | "heuristic" | "all";

export interface ChatSettingsItem {
  id: string;
  name: string;
  chat: { triage: TriageValue<Mode> };
}

const COPY: TriageCopy<Mode> = {
  question: "어떤 채팅을 노트로 남길까요",
  modes: [
    { value: "model", label: "분류 모델 — 잡담만 오간 날은 건너뜀" },
    { value: "heuristic", label: "규칙 — 봇·앱 메시지만 있는 날은 건너뜀" },
    { value: "all", label: "모두 — 메시지가 있는 날은 모두 노트로 남김" },
  ],
  placeholder: "예: 회의 일정·결정·요청은 남기고 인사나 잡담만 있는 날은 버려 주세요.",
  fallbackNote:
    "모델이 응답하지 못하면 규칙으로 대신 판단하므로 사람이 쓴 채팅은 잃지 않습니다. 노트로 만들 때 한 번만 판단하고, 이미 남긴 날은 다시 판단하지 않습니다. 건너뛴 날은 설정을 바꿔도 다시 가져오지 않고, 그날 메시지가 바뀔 때만 다시 판단합니다.",
};

/** Name and chat-triage settings of one Teams connection. */
export function ChatSettings({ item }: { item: ChatSettingsItem }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(item.name);
  const [triage, setTriage] = useState(item.chat.triage);

  const save = useMutation({
    mutationFn: () => updateIntegrationFn({ data: { id: item.id, name, chat: { triage } } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["integrations"] }),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate();
  };

  if (!open) {
    return (
      <div>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          채팅 분류 설정
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg bg-muted/40 p-3">
      <label className="grid gap-1.5 text-sm">
        이름
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
      </label>
      <TriageFields value={triage} onChange={setTriage} copy={COPY} />
      {save.error ? (
        <Alert variant="destructive">
          <AlertDescription>{save.error.message}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending}>
          {save.isPending ? <Spinner /> : null}
          저장
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          닫기
        </Button>
        {save.isSuccess ? <span className="self-center text-xs text-muted-foreground">저장했어요.</span> : null}
      </div>
    </form>
  );
}
