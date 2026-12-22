import type { NoteRow } from "@h82/brain-api";
import * as Haptics from "expo-haptics";
import { toApiError, userMessage } from "../core/api-error";
import { api } from "./api";
import { refreshNotes } from "./query";
import { showToast } from "./toast";

/** Note actions go straight to the server: they change what is there, so offline they fail and say so. */
async function act(work: () => Promise<unknown>, done?: { message: string; undo?: () => void }): Promise<boolean> {
  try {
    await work();
  } catch (error) {
    showToast(userMessage(toApiError(error)));
    // The note may have changed elsewhere, as when it is already in the trash.
    void refreshNotes();
    return false;
  }
  void refreshNotes();
  if (done) {
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    showToast(done.message, done.undo && { label: "실행 취소", run: done.undo });
  }
  return true;
}

export const setDone = (note: Pick<NoteRow, "id">, done: boolean) =>
  act(
    () => api.resolve(note.id, done ? "done" : "reopen"),
    done ? { message: "할 일을 완료했어요", undo: () => void setDone(note, false) } : { message: "할 일을 다시 열었어요" },
  );

export const acceptSuggestion = (note: Pick<NoteRow, "id">) => act(() => api.acceptSuggestion(note.id), { message: "제안한 곳으로 옮겼어요" });

export const moveNote = (note: Pick<NoteRow, "id">, to: { workspace?: string; container: string | null }, where: string) =>
  act(() => api.move(note.id, to), { message: `${where}(으)로 옮겼어요` });

export const trashNote = (note: Pick<NoteRow, "id">) =>
  act(
    () => api.trash(note.id),
    { message: "노트를 삭제했어요", undo: () => void restoreNote(note) },
  );

export const restoreNote = (note: Pick<NoteRow, "id">) => act(() => api.restore(note.id), { message: "노트를 되돌렸어요" });
