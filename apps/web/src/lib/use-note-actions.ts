import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "@/components/ui/toast";
import type { ContainerDefinition } from "@/server/domain/instruct";
import { acceptSuggestionFn, instructNoteFn, updateContainerFn } from "@/server/fns/organize";
import { moveNoteFn, restoreNoteFn, trashNoteFn, undoNoteFn } from "@/server/fns/notes";
import type { NoteRow } from "@/server/fns/rows";
import { CONTAINER_KIND_LABEL } from "./labels";
import { invalidateNotes } from "./queries";

type Action =
  | { type: "accept"; id: string; label?: string }
  | { type: "move"; id: string; container?: string | null; workspace?: string; label?: string }
  | { type: "trash"; id: string }
  | { type: "instruct"; id: string; instruction: string };

/** What happened, for the toast and its undo. `redefined` is a container the instruction rewrote, with what it was. */
type Done = { trashed: true } | { trashed: false; label?: string; redefined?: { id: string; previous: Partial<ContainerDefinition> } };

export function useOrganize(listKey: readonly unknown[]) {
  const qc = useQueryClient();
  const accept = useServerFn(acceptSuggestionFn);
  const instruct = useServerFn(instructNoteFn);
  const move = useServerFn(moveNoteFn);
  const trash = useServerFn(trashNoteFn);
  const undo = useServerFn(undoNoteFn);
  const restore = useServerFn(restoreNoteFn);
  const updateContainer = useServerFn(updateContainerFn);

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
          return {
            trashed: false,
            label: result.created ? `새 ${kind} ${result.container.name}` : result.container.name,
            redefined: result.previous ? { id: result.container.id, previous: result.previous } : undefined,
          };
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
      const redefined = done.trashed ? undefined : done.redefined;
      const place = !done.trashed && done.label ? `‘${done.label}’에 ` : "";
      const label = done.trashed ? "휴지통으로 옮겼어요" : redefined ? `${place}정리하고 정의를 고쳤어요` : `${place}정리했어요`;
      if (redefined) {
        void qc.invalidateQueries({ queryKey: ["containers"] });
        void qc.invalidateQueries({ queryKey: ["container", redefined.id] });
      }
      toast.add({
        title: label,
        timeout: 5000,
        actionProps: {
          children: "되돌리기",
          onClick: async () => {
            const steps: (() => Promise<unknown>)[] = [done.trashed ? () => restore({ data: { id: action.id } }) : () => undo({ data: { id: action.id } })];
            if (redefined) steps.push(() => updateContainer({ data: { id: redefined.id, patch: redefined.previous } }));
            // The note and the container undo separately, so one failing never strands the other.
            const failed = (await Promise.allSettled(steps.map((step) => step()))).find((r) => r.status === "rejected");
            if (failed) toast.add({ title: "되돌리지 못했어요", description: String(failed.reason instanceof Error ? failed.reason.message : failed.reason), type: "error" });
            if (redefined) {
              await Promise.all([qc.invalidateQueries({ queryKey: ["containers"] }), qc.invalidateQueries({ queryKey: ["container", redefined.id] })]);
            }
            await invalidateNotes(qc, action.id);
          },
        },
      });
    },
    onSettled: (_r, _e, action) => invalidateNotes(qc, action.id),
  });
}
