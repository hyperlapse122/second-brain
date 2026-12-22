import * as Network from "expo-network";
import { AppState } from "react-native";
import { registerBackgroundSync } from "../background";
import { watchSession } from "../core/session-watch";
import { queryClient, wipeCache } from "./query";
import { loadSession, republishShareConfig, sessionStore } from "./session";
import { sync } from "./sync";

const run = (work: () => Promise<unknown>) => void work().catch(() => {});

/** Reads the session if that is still to be done, then takes in and sends what is waiting. */
export async function openApp(): Promise<void> {
  await loadSession();
  await republishShareConfig().catch(() => {});
  await sync();
}

/** Starts what keeps the app current. Returns how to stop it. */
export function startLifecycle(): () => void {
  const stopSession = watchSession(sessionStore, {
    started() {
      run(sync);
      run(registerBackgroundSync);
    },
    // The outbox stays.
    ended: () => run(wipeCache),
  });

  const appState = AppState.addEventListener("change", (next) => {
    if (next !== "active") return;
    run(openApp);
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

  run(openApp);

  return () => {
    stopSession();
    appState.remove();
    network.remove();
  };
}
