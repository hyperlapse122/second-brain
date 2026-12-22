import { useState } from "react";
import { updateIntegrationFn } from "@/server/fns/integrations";
import { githubScopeSchema, type GithubScope } from "@/shared/github";
import { GithubScopeEditor } from "./github-scope-editor";
import { SettingsDisclosure } from "./settings-disclosure";

/** What one GitHub connection mirrors. Saving starts the sync over from two weeks back; notes already made stay. */
export function GithubSettings({ item }: { item: { id: string; github: GithubScope } }) {
  const [scope, setScope] = useState(item.github);

  return (
    <SettingsDisclosure label="가져올 항목 설정" save={() => updateIntegrationFn({ data: { id: item.id, github: scope } })} canSave={githubScopeSchema.safeParse(scope).success}>
      <GithubScopeEditor value={scope} onChange={setScope} />
      <p className="text-xs text-muted-foreground">저장하면 최근 2주에 바뀐 항목부터 다시 읽어요. 이미 만든 노트는 그대로 남아요.</p>
    </SettingsDisclosure>
  );
}
