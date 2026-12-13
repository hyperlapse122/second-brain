import { captureNoteFn } from "@/server/fns/notes";
import { noteKeys } from "./queries";
import { useBrainMutation } from "./use-brain-mutation";

export type CaptureInput = Parameters<typeof captureNoteFn>[0]["data"];

export function useCapture() {
  return useBrainMutation(captureNoteFn, {
    success: () => ({ title: "기록했어요", description: "분류는 잠시 뒤에 제안돼요.", type: "success", timeout: 2500 }),
    errorTitle: "기록하지 못했어요",
    invalidate: noteKeys(),
  });
}
