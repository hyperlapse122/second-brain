import * as SecureStore from "expo-secure-store";
import { ApiError, failureFromResponse } from "../core/api-error";
import { metadataUrl, parseMetadata, parseTokens, refreshGrant, revocationUrl, type ServerMetadata } from "../core/oauth";
import { createSessionManager, type Session } from "../core/session-manager";
import type { SessionState } from "../core/session-watch";
import { usableWorkspace } from "../core/workspace";
import { formBody, send } from "./http";
import { prefsStore, setPrefs } from "./prefs";
import { writeShareConfig } from "./share-config";
import { createStore } from "./store";

const KEY = "session";
/** Readable by the background task while the device is locked, and never in a backup restored elsewhere. */
const OPTIONS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY };

export const sessionStore = createStore<SessionState>({ status: "loading" });

const publicState = (session: Session | null): SessionState =>
  session ? { status: "signedIn", origin: session.origin, clientId: session.clientId } : { status: "signedOut" };

const show = (session: Session | null) => {
  const next = publicState(session);
  // A refresh changes only the tokens: the screens see no change.
  if (JSON.stringify(next) !== JSON.stringify(sessionStore.get())) sessionStore.set(next);
};

export async function fetchMetadata(origin: string): Promise<ServerMetadata> {
  const response = await send(metadataUrl(origin), { headers: { Accept: "application/json" } });
  if (response.status !== 200) throw failureFromResponse(response.status, response.body);
  return parseMetadata(response.body, origin);
}

/** A sign-in after this registers a new client. */
export function forgetClientId(origin: string): void {
  const { [origin]: _dropped, ...clientIds } = prefsStore.get().clientIds;
  setPrefs({ clientIds });
}

/** A chosen workspace, or null for the default when the server no longer lists it. */
export const usable = (workspace: string | null) => usableWorkspace(workspace, prefsStore.get().activeWorkspaces);

const publish = (session: Session | null) =>
  writeShareConfig(
    session && {
      origin: session.origin,
      accessToken: session.tokens.accessToken,
      expiresAt: session.tokens.expiresAt,
      workspace: usable(prefsStore.get().shareWorkspace),
    },
  );

export const sessions = createSessionManager({
  async load() {
    const stored = await SecureStore.getItemAsync(KEY, OPTIONS);
    return stored ? (JSON.parse(stored) as Session) : null;
  },
  async save(session) {
    if (session) await SecureStore.setItemAsync(KEY, JSON.stringify(session), OPTIONS);
    else await SecureStore.deleteItemAsync(KEY, OPTIONS);
    // What the share target knows is written again when the app opens. The session itself is safe by now.
    await publish(session).catch(() => {});
  },
  async refresh({ origin, clientId, tokens }) {
    const metadata = await fetchMetadata(origin);
    const response = await send(metadata.tokenEndpoint, formBody(refreshGrant(origin, { clientId, refreshToken: tokens.refreshToken })));
    if (response.status !== 200) {
      const failure = failureFromResponse(response.status, response.body);
      // A client the server no longer knows cannot refresh either; sign-in registers again.
      if (failure.code !== "invalid_client") throw failure;
      forgetClientId(origin);
      throw new ApiError({ status: 400, code: "invalid_grant", message: failure.message });
    }
    return parseTokens(response.body, Date.now(), tokens.refreshToken);
  },
  changed: show,
  now: Date.now,
});

/** Reads the stored session. When storage cannot be read, the screens say so until a later call can. */
export async function loadSession(): Promise<void> {
  try {
    show(await sessions.current());
  } catch {
    if (sessionStore.get().status === "loading") sessionStore.set({ status: "unreadable" });
  }
}

/** Signs out on this device at once, then tells the server to end the refresh token. Offline, the token lapses unused. */
export async function signOut(): Promise<void> {
  const session = await sessions.current().catch(() => null);
  await sessions.signOut();
  if (!session) return;
  await send(revocationUrl(session.origin), formBody({ token: session.tokens.refreshToken, token_type_hint: "refresh_token", client_id: session.clientId })).catch(() => {});
}

/** Sets where shares go, and tells the share target. */
export async function setShareWorkspace(workspace: string | null): Promise<void> {
  setPrefs({ shareWorkspace: workspace });
  await republishShareConfig();
}

/** Takes note of what the server lists, and tells the share target when the workspace for shares went or came back. */
export async function noteActiveWorkspaces(slugs: string[]): Promise<void> {
  const before = usable(prefsStore.get().shareWorkspace);
  if (JSON.stringify(slugs) !== JSON.stringify(prefsStore.get().activeWorkspaces)) setPrefs({ activeWorkspaces: slugs });
  if (usable(prefsStore.get().shareWorkspace) !== before) await republishShareConfig();
}

/** Writes the share config again, since `save` ignores a failed write of it. */
export async function republishShareConfig(): Promise<void> {
  await publish(await sessions.current());
}
