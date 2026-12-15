import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { updateIntegrationFn } from "@/server/fns/integrations";
import { TriageFields, type TriageCopy, type TriageValue } from "./triage-fields";

type Mode = "heuristic" | "model";

export interface MailSettingsItem {
  id: string;
  name: string;
  mail: { triage: TriageValue<Mode>; attachments: boolean };
}

const COPY: TriageCopy<Mode> = {
  question: "어떤 메일을 노트로 남길까요",
  modes: [
    { value: "heuristic", title: "규칙", description: "자동 발송·뉴스레터로 보이는 메일만 건너뛰어요." },
    { value: "model", title: "분류 모델", description: "모델이 남길 가치가 있는지 판단해요." },
  ],
  placeholder: "예: 채용, 계약, 고객 문의는 남기고 마케팅 메일은 버려 주세요.",
  fallbackNote: "모델이 응답하지 못하면 규칙으로 대신 판단하므로 메일을 잃지 않습니다.",
};

/** Name and mail-triage settings of one IMAP or Microsoft 365 connection. */
export function MailSettings({ item }: { item: MailSettingsItem }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(item.name);
  const [triage, setTriage] = useState(item.mail.triage);
  const [attachments, setAttachments] = useState(item.mail.attachments);

  const save = useMutation({
    mutationFn: () => updateIntegrationFn({ data: { id: item.id, name, mail: { triage, attachments } } }),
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
          메일 분류 설정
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
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={attachments} onChange={(e) => setAttachments(e.target.checked)} />
        첨부 파일 내용을 노트에 포함
      </label>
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
