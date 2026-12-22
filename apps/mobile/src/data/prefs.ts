import Storage from "expo-sqlite/kv-store";
import { createStore } from "./store";

/** Choices kept on the device. None of them is secret. Workspaces are slugs; null means the grant's default, or all. */
export interface Prefs {
  shareWorkspace: string | null;
  captureWorkspace: string | null;
  filterWorkspace: string | null;
  /** The slugs the server last listed as active. Null until it has: nothing is known to be gone. */
  activeWorkspaces: string[] | null;
  lastOrigin: string | null;
  /** The OAuth client this install registered, per server origin. */
  clientIds: Record<string, string>;
}

const KEY = "prefs";
const EMPTY: Prefs = { shareWorkspace: null, captureWorkspace: null, filterWorkspace: null, activeWorkspaces: null, lastOrigin: null, clientIds: {} };

function read(): Prefs {
  try {
    return { ...EMPTY, ...(JSON.parse(Storage.getItemSync(KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    return EMPTY;
  }
}

export const prefsStore = createStore<Prefs>(read());

export function setPrefs(patch: Partial<Prefs>): void {
  const next = { ...prefsStore.get(), ...patch };
  Storage.setItemSync(KEY, JSON.stringify(next));
  prefsStore.set(next);
}
