import * as Crypto from "expo-crypto";
import * as WebBrowser from "expo-web-browser";
import { Platform } from "react-native";
import { failureFromResponse } from "../core/api-error";
import { authorizationUrl, codeGrant, parseCallback, parseTokens, REDIRECT_URI, registrationRequest, type ServerMetadata } from "../core/oauth";
import { formBody, send } from "./http";
import { prefsStore, setPrefs } from "./prefs";
import { fetchMetadata, sessions } from "./session";

const base64Url = (base64: string) => base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

const randomToken = () => base64Url(btoa(String.fromCharCode(...Crypto.getRandomBytes(32))));

/** A sign-in after this registers a new client. */
function forgetClientId(origin: string) {
  const { [origin]: _dropped, ...clientIds } = prefsStore.get().clientIds;
  setPrefs({ clientIds });
}

/** One client per install and server. */
async function clientId(origin: string, metadata: ServerMetadata): Promise<string> {
  const known = prefsStore.get().clientIds[origin];
  if (known) return known;
  const name = `Second Brain (${Platform.OS === "ios" ? "iPhone" : "Android"})`;
  const response = await send(metadata.registrationEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(registrationRequest(name)),
  });
  const id = (response.body as { client_id?: unknown } | null)?.client_id;
  if (response.status >= 300 || typeof id !== "string") throw failureFromResponse(response.status, response.body);
  setPrefs({ clientIds: { ...prefsStore.get().clientIds, [origin]: id } });
  return id;
}

/** Signs in through the system browser. False when the owner closed it. */
export async function signIn(origin: string): Promise<boolean> {
  const metadata = await fetchMetadata(origin);
  const id = await clientId(origin, metadata);
  const verifier = randomToken();
  const state = randomToken();
  const challenge = base64Url(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 }));
  const result = await WebBrowser.openAuthSessionAsync(authorizationUrl(metadata, origin, { clientId: id, challenge, state }), REDIRECT_URI);
  if (result.type !== "success") {
    // A server that lost this client only says so on its own page, which the owner can only close.
    forgetClientId(origin);
    return false;
  }
  const { code } = parseCallback(result.url, { state, issuer: metadata.issuer });
  const response = await send(metadata.tokenEndpoint, formBody(codeGrant(origin, { clientId: id, code, verifier })));
  if (response.status !== 200) {
    const failure = failureFromResponse(response.status, response.body);
    if (failure.code === "invalid_client") forgetClientId(origin);
    throw failure;
  }
  // Workspace slugs belong to a server: another one starts from its defaults.
  const moved = prefsStore.get().lastOrigin !== origin;
  setPrefs({ lastOrigin: origin, ...(moved ? { shareWorkspace: null, captureWorkspace: null, filterWorkspace: null, activeWorkspaces: null } : {}) });
  await sessions.signIn({ origin, clientId: id, tokens: parseTokens(response.body, Date.now()) });
  return true;
}
