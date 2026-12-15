import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { updateIntegrationFn } from "@/server/fns/integrations";
import type { DriveSource } from "@/shared/drive";
import { DriveSourcesEditor } from "./drive-sources-editor";

export interface DriveSettingsItem {
  id: string;
  drive: { sources: DriveSource[] };
}

/** The Drive files one Google connection mirrors. Saving starts the sync over: new matches are imported and files that no longer match are removed. */
export function DriveSettings({ item }: { item: DriveSettingsItem }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState(item.drive.sources);

  const save = useMutation({
    mutationFn: () => updateIntegrationFn({ data: { id: item.id, drive: { sources } } }),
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
          가져올 파일 설정
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg bg-muted/40 p-3">
      <DriveSourcesEditor value={sources} onChange={setSources} />
      <p className="text-xs text-muted-foreground">저장하면 다음 동기화에서 다시 훑어요. 더 이상 해당하지 않는 파일의 노트는 휴지통으로 가요.</p>
      {save.error ? (
        <Alert variant="destructive">
          <AlertDescription>{save.error.message}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={save.isPending || sources.length === 0}>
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
