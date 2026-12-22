import { Host } from "@expo/ui";
import { SnackbarHost, type SnackbarHostRef } from "@expo/ui/jetpack-compose";
import { useEffect, useRef } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useStore } from "../data/store";
import { hideToast, toastStore } from "../data/toast";

export function Snackbar() {
  const toast = useStore(toastStore);
  const insets = useSafeAreaInsets();
  const host = useRef<SnackbarHostRef>(null);

  useEffect(() => {
    if (!toast) return;
    void host.current?.showSnackbar({
      message: toast.message,
      ...(toast.action ? { actionLabel: toast.action.label, duration: "long" as const } : {}),
    }).then((result) => {
      if (toastStore.get()?.id !== toast.id) return;
      hideToast();
      if (result === "actionPerformed") toast.action?.run();
    }).catch(() => {
      if (toastStore.get()?.id === toast.id) hideToast();
    });
  }, [toast]);

  return toast ? (
    <Host
      key={toast.id}
      matchContents={{ vertical: true }}
      style={{ position: "absolute", bottom: insets.bottom + 162, left: insets.left + 16, right: insets.right + 16 }}
    >
      <SnackbarHost ref={host} />
    </Host>
  ) : null;
}
