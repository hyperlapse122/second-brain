import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { formatRelative } from "@/lib/format";
import { askThreadsQuery } from "@/lib/queries";
import { useBrainMutation } from "@/lib/use-brain-mutation";
import { cn } from "@/lib/utils";
import type { AskThreadRow } from "@/server/domain/ask-threads";
import { deleteAskThreadFn } from "@/server/fns/ask";

export type AskSearch = { q?: string; thread?: string };

/** Plain `/ask` and "새 대화" both start a fresh thread, so a new question never lands in the conversation that was open. */
export function newThreadSearch(prev: AskSearch): AskSearch {
  return { ...prev, q: undefined, thread: crypto.randomUUID() };
}

export function AskHistory({ currentId, onNavigate }: { currentId: string; onNavigate?: () => void }) {
  const { data: threads, isPending } = useQuery(askThreadsQuery());
  const navigate = useNavigate();
  const [pending, setPending] = useState<AskThreadRow | null>(null);
  const remove = useBrainMutation(deleteAskThreadFn, {
    invalidate: [["ask-threads"]],
    errorTitle: "대화를 지우지 못했어요",
    onSuccess: (_result, data) => {
      if (data.id !== currentId) return;
      onNavigate?.();
      void navigate({ to: "/ask", search: newThreadSearch, replace: true });
    },
  });

  function confirmDelete() {
    if (pending) remove.mutate({ id: pending.id });
    setPending(null);
  }

  return (
    <nav aria-label="최근 묻기" className="flex flex-col gap-1 p-2">
      <div className="flex items-center justify-between gap-2 pr-1 pl-2">
        <h2 className="text-xs font-medium text-muted-foreground">최근 묻기</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="새 대화"
          onClick={() => {
            onNavigate?.();
            void navigate({ to: "/ask", search: newThreadSearch, replace: true });
          }}
        >
          <PlusIcon />
        </Button>
      </div>
      {isPending ? (
        <p className="flex justify-center py-6">
          <Spinner />
        </p>
      ) : threads && threads.length > 0 ? (
        <ul className="flex flex-col gap-0.5">
          {threads.map((thread) => (
            <li key={thread.id} className="group relative">
              <Link
                to="/ask"
                search={{ thread: thread.id }}
                onClick={onNavigate}
                aria-current={thread.id === currentId ? "page" : undefined}
                className={cn(
                  "flex flex-col gap-0.5 rounded-lg py-1.5 pr-9 pl-2 text-sm transition-colors hover:bg-accent",
                  thread.id === currentId ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <span className="truncate">{thread.title || "새 대화"}</span>
                <span className="text-xs text-muted-foreground">{formatRelative(thread.updatedAt)}</span>
              </Link>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={`“${thread.title || "새 대화"}” 대화 지우기`}
                onClick={() => setPending(thread)}
                className="absolute top-2 right-1.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100"
              >
                <Trash2Icon />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2 py-6 text-center text-sm text-muted-foreground">아직 대화가 없어요.</p>
      )}

      <AlertDialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>“{pending?.title || "새 대화"}” 대화를 지울까요?</AlertDialogTitle>
            <AlertDialogDescription>주고받은 답까지 함께 사라져요. 되돌릴 수 없어요. 노트는 그대로 남아요.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>취소</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={confirmDelete}>
              지우기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </nav>
  );
}
