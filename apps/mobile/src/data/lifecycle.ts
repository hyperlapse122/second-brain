import * as Network from "expo-network";
import { AppState } from "react-native";
import { registerBackgroundSync } from "../background";
import { queryClient, wipeCache } from "./query";
import { loadSession, republishShareConfig, sessionStore } from "./session";
import { sync } from "./sync";
import { showToast } from "./toast";

const run = (work: () => Promise<unknown>) => void work().catch(() => {});

/** Starts what keeps the app current. Returns how to stop it. */
export function startLifecycle(): () => void {
  let status = sessionStore.get().status;
  const stopSession = sessionStore.subscribe(() => {
    const previous = status;
    status = sessionStore.get().status;
    if (status === previous) return;
    if (status === "signedIn") {
      run(sync);
      run(registerBackgroundSync);
    }
    // Both a sign-out and a session the server ended, also one that ended while the app was closed. The outbox stays.
    if (status === "signedOut") run(wipeCache);
  });

  const appState = AppState.addEventListener("change", (next) => {
    if (next !== "active") return;
    run(sync);
    void queryClient.invalidateQueries({ refetchType: "active" });
  });

  let connected = true;
  const network = Network.addNetworkStateListener(({ isConnected }) => {
    const back = !connected && isConnected === true;
    connected = isConnected !== false;
    if (!back) return;
    run(sync);
    void queryClient.refetchQueries({ type: "active" });
  });

  loadSession()
    .then(async () => {
      await republishShareConfig();
      await sync();
    })
    .catch(() => showToast("저장된 로그인 정보를 읽지 못했어요."));

  return () => {
    stopSession();
    appState.remove();
    network.remove();
  };
}
