import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "@/components/ui/toast";
import { acceptSuggestionFn, instructNoteFn } from "@/server/fns/organize";
import { moveNoteFn, restoreNoteFn, trashNoteFn, undoNoteFn } from "@/server/fns/notes";
import type { NoteRow } from "@/server/fns/rows";
import { CONTAINER_KIND_LABEL } from "./labels";
import { invalidateNotes } from "./queries";

type Action =
  | { type: "accept"; id: string; label?: string }
  | { type: "move"; id: string; container?: string | null; workspace?: string; label?: string }
  | { type: "trash"; id: string }
  | { type: "instruct"; id: string; instruction: string };

/** What happened, for the toast and its undo. */
type Done = { trashed: true } | { trashed: false; label?: string };

export function useOrganize(listKey: readonly unknown[]) {
  const qc = useQueryClient();
  const accept = useServerFn(acceptSuggestionFn);
  const instruct = useServerFn(instructNoteFn);
  const move = useServerFn(moveNoteFn);
  const trash = useServerFn(trashNoteFn);
  const undo = useServerFn(undoNoteFn);
  const restore = useServerFn(restoreNoteFn);

  const removeFromList = (id: string) => qc.setQueryData<NoteRow[]>(listKey, (rows) => rows?.filter((r) => r.id !== id));

  return useMutation({
    mutationFn: async (action: Action): Promise<Done> => {
      switch (action.type) {
        case "accept":
          await accept({ data: { noteId: action.id } });
          return { trashed: false, label: action.label };
        case "move":
          await move({ data: { id: action.id, container: action.container, workspace: action.workspace } });
          return { trashed: false, label: action.label };
        case "trash":
          await trash({ data: { id: action.id } });
          return { trashed: true };
        case "instruct": {
          const result = await instruct({ data: { noteId: action.id, instruction: action.instruction } });
          if (result.outcome === "trashed") return { trashed: true };
          const kind = CONTAINER_KIND_LABEL[result.container.kind];
          return { trashed: false, label: result.created ? `새 ${kind} ${result.container.name}` : result.container.name };
        }
      }
    },
    onMutate: async (action) => {
      await qc.cancelQueries({ queryKey: listKey });
      const previous = qc.getQueryData<NoteRow[]>(listKey);
      // An instruction may come back unclear, so its note leaves the list only once the server acted on it.
      if (action.type !== "instruct") removeFromList(action.id);
      return { previous };
    },
    onError: (error, _action, ctx) => {
      if (ctx?.previous) qc.setQueryData(listKey, ctx.previous);
      toast.add({ title: "처리하지 못했어요", description: error.message, type: "error" });
    },
    onSuccess: (done, action) => {
      removeFromList(action.id);
      const label = done.trashed ? "휴지통으로 옮겼어요" : done.label ? `‘${done.label}’에 정리했어요` : "정리했어요";
      toast.add({
        title: label,
        timeout: 5000,
        actionProps: {
          children: "되돌리기",
          onClick: async () => {
            if (done.trashed) await restore({ data: { id: action.id } });
            else await undo({ data: { id: action.id } });
            await invalidateNotes(qc, action.id);
          },
        },
      });
    },
    onSettled: (_r, _e, action) => invalidateNotes(qc, action.id),
  });
}
