import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { updateIntegrationFn } from "@/server/fns/integrations";
import { nativeSelectClass } from "./target-select";

type Mode = "heuristic" | "model";
type Model = "clef-flash" | "clef" | "clef-2";

export interface MailSettingsItem {
  id: string;
  name: string;
  mail: { triage: { mode: Mode; model: Model; instructions: string; threshold: number }; attachments: boolean };
}

const MODEL_LABEL: Record<Model, string> = { "clef-flash": "Clef Flash (빠르고 저렴)", clef: "Clef", "clef-2": "Clef 2 (가장 정확)" };

/** Name and mail-triage settings of one IMAP or Microsoft 365 connection. */
export function MailSettings({ item }: { item: MailSettingsItem }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(item.name);
  const [mode, setMode] = useState<Mode>(item.mail.triage.mode);
  const [model, setModel] = useState<Model>(item.mail.triage.model);
  const [instructions, setInstructions] = useState(item.mail.triage.instructions);
  const [threshold, setThreshold] = useState(item.mail.triage.threshold);
  const [attachments, setAttachments] = useState(item.mail.attachments);

  const save = useMutation({
    mutationFn: () => updateIntegrationFn({ data: { id: item.id, name, mail: { triage: { mode, model, instructions, threshold }, attachments } } }),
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
      <label className="grid gap-1.5 text-sm">
        어떤 메일을 노트로 남길까요
        <select className={nativeSelectClass} value={mode} onChange={(e) => setMode(e.target.value as Mode)}>
          <option value="heuristic">규칙 — 자동 발송·뉴스레터로 보이는 메일만 건너뜀</option>
          <option value="model">분류 모델 — 모델이 남길 가치가 있는지 판단</option>
        </select>
      </label>
      {mode === "model" ? (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="grid gap-1.5 text-sm">
              모델
              <select className={nativeSelectClass} value={model} onChange={(e) => setModel(e.target.value as Model)}>
                {(Object.keys(MODEL_LABEL) as Model[]).map((m) => (
                  <option key={m} value={m}>{MODEL_LABEL[m]}</option>
                ))}
              </select>
            </label>
            <label className="grid gap-1.5 text-sm">
              기준 확률 ({threshold.toFixed(2)})
              <input type="range" min={0} max={1} step={0.05} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
              <span className="text-xs text-muted-foreground">남길 확률이 이 값 이상이면 노트로 만듭니다. 높일수록 까다롭게 고릅니다.</span>
            </label>
          </div>
          <label className="grid gap-1.5 text-sm">
            내 기준 (선택)
            <Textarea
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              maxLength={2000}
              placeholder="예: 채용, 계약, 고객 문의는 남기고 마케팅 메일은 버려 주세요."
            />
          </label>
          <p className="text-xs text-muted-foreground">모델이 응답하지 못하면 규칙으로 대신 판단하므로 메일을 잃지 않습니다.</p>
        </>
      ) : null}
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
