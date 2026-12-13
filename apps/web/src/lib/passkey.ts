/**
 * WebAuthn ceremonies against better-auth's passkey endpoints. Pages load this module with `import()`
 * only when a passkey is in play, so `@simplewebauthn/browser` stays out of the dashboard bundle.
 */
import {
  browserSupportsWebAuthnAutofill,
  startAuthentication,
  startRegistration,
  WebAuthnError,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
} from "@simplewebauthn/browser";
import { completeSignIn, postJson, type SignInResult } from "./auth-client";

export { browserSupportsWebAuthn, browserSupportsWebAuthnAutofill } from "@simplewebauthn/browser";

async function getJson(path: string): Promise<Response | null> {
  try {
    return await fetch(path, { credentials: "same-origin" });
  } catch {
    return null;
  }
}

export type PasskeySignInResult = SignInResult | { ok: false; reason: "cancelled" };

/**
 * With `autoFill`, the browser offers saved passkeys in the username field's autofill list and the
 * promise waits until one is picked; a later explicit sign-in aborts the waiting one.
 */
export async function signInWithPasskey(input: { autoFill?: boolean; oauthQuery?: string }): Promise<PasskeySignInResult> {
  if (input.autoFill && !(await browserSupportsWebAuthnAutofill())) return { ok: false, reason: "cancelled" };
  const options = await getJson("/api/auth/passkey/generate-authenticate-options");
  if (!options?.ok) return { ok: false, reason: "unavailable" };
  const optionsJSON = (await options.json()) as PublicKeyCredentialRequestOptionsJSON;
  let response;
  try {
    response = await startAuthentication({ optionsJSON, useBrowserAutofill: input.autoFill });
  } catch {
    return { ok: false, reason: "cancelled" };
  }
  return completeSignIn("/api/auth/passkey/verify-authentication", { response, oauth_query: input.oauthQuery });
}

export type RegisterPasskeyResult =
  | { ok: true }
  | { ok: false; reason: "cancelled" | "already-registered" | "stale-session" | "unavailable"; message?: string };

export async function registerPasskey(name: string | undefined): Promise<RegisterPasskeyResult> {
  const options = await getJson("/api/auth/passkey/generate-register-options");
  if (options?.status === 403) return { ok: false, reason: "stale-session" };
  if (!options?.ok) return { ok: false, reason: "unavailable" };
  const optionsJSON = (await options.json()) as PublicKeyCredentialCreationOptionsJSON;
  let response;
  try {
    response = await startRegistration({ optionsJSON });
  } catch (error) {
    if (error instanceof WebAuthnError && error.code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED") return { ok: false, reason: "already-registered" };
    if (error instanceof Error && error.name === "NotAllowedError") return { ok: false, reason: "cancelled" };
    return { ok: false, reason: "unavailable", message: error instanceof Error ? error.message : undefined };
  }
  const verified = await postJson("/api/auth/passkey/verify-registration", { response, name });
  if (!verified) return { ok: false, reason: "unavailable" };
  if (verified.status === 403) return { ok: false, reason: "stale-session" };
  return verified.ok ? { ok: true } : { ok: false, reason: "unavailable" };
}
