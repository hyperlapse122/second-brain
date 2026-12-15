import { useState } from "react";
import { updateIntegrationFn } from "@/server/fns/integrations";
import type { DriveSource } from "@/shared/drive";
import { DriveSourcesEditor } from "./drive-sources-editor";
import { SettingsDisclosure } from "./settings-disclosure";

export interface DriveSettingsItem {
  id: string;
  drive: { sources: DriveSource[] };
}

/** The Drive files one Google connection mirrors. Saving starts the sync over: new matches are imported and files that no longer match are removed. */
export function DriveSettings({ item }: { item: DriveSettingsItem }) {
  const [sources, setSources] = useState(item.drive.sources);

  return (
    <SettingsDisclosure label="가져올 파일 설정" save={() => updateIntegrationFn({ data: { id: item.id, drive: { sources } } })} canSave={sources.length > 0}>
      <DriveSourcesEditor value={sources} onChange={setSources} />
      <p className="text-xs text-muted-foreground">저장하면 다음 동기화에서 다시 훑어요. 더 이상 해당하지 않는 파일의 노트는 휴지통으로 가요.</p>
    </SettingsDisclosure>
  );
}
