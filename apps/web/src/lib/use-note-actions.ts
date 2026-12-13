import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "@/components/ui/toast";
import { acceptSuggestionFn } from "@/server/fns/organize";
import { moveNoteFn, restoreNoteFn, trashNoteFn, undoNoteFn } from "@/server/fns/notes";
import type { NoteRow } from "@/server/fns/rows";
import { invalidateNotes } from "./queries";

type Action =
  | { type: "accept"; id: string; label?: string }
  | { type: "move"; id: string; container?: string | null; workspace?: string; label?: string }
  | { type: "trash"; id: string };

export function useOrganize(listKey: readonly unknown[]) {
  const qc = useQueryClient();
  const accept = useServerFn(acceptSuggestionFn);
  const move = useServerFn(moveNoteFn);
  const trash = useServerFn(trashNoteFn);
  const undo = useServerFn(undoNoteFn);
  const restore = useServerFn(restoreNoteFn);

  return useMutation({
    mutationFn: async (action: Action) => {
      if (action.type === "accept") return accept({ data: { noteId: action.id } });
      if (action.type === "move") return move({ data: { id: action.id, container: action.container, workspace: action.workspace } });
      return trash({ data: { id: action.id } });
    },
    onMutate: async (action) => {
      await qc.cancelQueries({ queryKey: listKey });
      const previous = qc.getQueryData<NoteRow[]>(listKey);
      qc.setQueryData<NoteRow[]>(listKey, (rows) => rows?.filter((r) => r.id !== action.id));
      return { previous };
    },
    onError: (error, _action, ctx) => {
      if (ctx?.previous) qc.setQueryData(listKey, ctx.previous);
      toast.add({ title: "처리하지 못했어요", description: error.message, type: "error" });
    },
    onSuccess: (_result, action) => {
      const label = action.type === "trash" ? "휴지통으로 옮겼어요" : action.label ? `‘${action.label}’에 정리했어요` : "정리했어요";
      toast.add({
        title: label,
        timeout: 5000,
        actionProps: {
          children: "되돌리기",
          onClick: async () => {
            if (action.type === "trash") await restore({ data: { id: action.id } });
            else await undo({ data: { id: action.id } });
            await invalidateNotes(qc, action.id);
          },
        },
      });
    },
    onSettled: (_r, _e, action) => invalidateNotes(qc, action.id),
  });
}
