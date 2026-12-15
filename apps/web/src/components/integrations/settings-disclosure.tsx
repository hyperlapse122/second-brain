import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent, type ReactNode } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/** The shell every settings panel shares: a button that opens a form, whose Save runs `save` and refreshes the integration list. The panel supplies the fields. */
export function SettingsDisclosure({ label, save, canSave = true, children }: { label: string; save: () => Promise<unknown>; canSave?: boolean; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const mutation = useMutation({ mutationFn: save, onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["integrations"] }) });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    mutation.mutate();
  };

  if (!open) {
    return (
      <div>
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          {label}
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg bg-muted/40 p-3">
      {children}
      {mutation.error ? (
        <Alert variant="destructive">
          <AlertDescription>{mutation.error.message}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={mutation.isPending || !canSave}>
          {mutation.isPending ? <Spinner /> : null}
          저장
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
          닫기
        </Button>
        {mutation.isSuccess ? <span className="self-center text-xs text-muted-foreground">저장했어요.</span> : null}
      </div>
    </form>
  );
}
