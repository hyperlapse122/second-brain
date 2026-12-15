import { useState } from "react";
import { Input } from "@/components/ui/input";
import { updateIntegrationFn } from "@/server/fns/integrations";
import { SettingsDisclosure } from "./settings-disclosure";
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
    { value: "model", title: "분류 모델", description: "잡담만 오간 날은 건너뛰어요." },
    { value: "heuristic", title: "규칙", description: "봇·앱 메시지만 있는 날은 건너뛰어요." },
    { value: "all", title: "모두", description: "메시지가 있는 날은 모두 노트로 남겨요." },
  ],
  placeholder: "예: 회의 일정·결정·요청은 남기고 인사나 잡담만 있는 날은 버려 주세요.",
  fallbackNote:
    "모델이 응답하지 못하면 규칙으로 대신 판단하므로 사람이 쓴 채팅은 잃지 않습니다. 노트로 만들 때 한 번만 판단하고, 이미 남긴 날은 다시 판단하지 않습니다. 건너뛴 날은 설정을 바꿔도 다시 가져오지 않고, 그날 메시지가 바뀔 때만 다시 판단합니다.",
};

export function ChatSettings({ item }: { item: ChatSettingsItem }) {
  const [name, setName] = useState(item.name);
  const [triage, setTriage] = useState(item.chat.triage);

  return (
    <SettingsDisclosure label="채팅 분류 설정" save={() => updateIntegrationFn({ data: { id: item.id, name, chat: { triage } } })}>
      <label className="grid gap-1.5 text-sm">
        이름
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} required />
      </label>
      <TriageFields value={triage} onChange={setTriage} copy={COPY} />
    </SettingsDisclosure>
  );
}
