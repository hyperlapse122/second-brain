const SIGNED_PARAMS = "ba_param";

/**
 * The part of a page's query string that better-auth signed when it redirected here from
 * `/oauth2/authorize`: the parameters listed in `ba_param`, plus `sig`. Undefined when the page was
 * not reached through an OAuth authorization. Mirrors `buildSignedOAuthQuery` in
 * `@better-auth/oauth-provider/client`.
 */
export function signedOAuthQuery(search: string): string | undefined {
  const params = new URLSearchParams(search);
  const names = new Set(params.getAll(SIGNED_PARAMS));
  if (!params.has("sig") || names.size === 0) return undefined;
  const signed = new URLSearchParams();
  for (const [key, value] of params) if (key === "sig" || key === SIGNED_PARAMS || names.has(key)) signed.append(key, value);
  return signed.toString();
}

export type SignInResult =
  | { ok: true; continueTo: string | null }
  | { ok: false; reason: "wrong" | "locked" | "unavailable" };

export async function signIn(input: { email: string; password: string; oauthQuery?: string }): Promise<SignInResult> {
  return completeSignIn("/api/auth/sign-in/email", { email: input.email, password: input.password, rememberMe: true, oauth_query: input.oauthQuery });
}

/** Posts the last step of a sign-in. When an OAuth authorization is waiting, better-auth answers with where to continue. */
export async function completeSignIn(path: string, body: Record<string, unknown>): Promise<SignInResult> {
  const response = await postJson(path, body);
  if (!response) return { ok: false, reason: "unavailable" };
  if (response.status === 429) return { ok: false, reason: "locked" };
  if (response.status === 401 || response.status === 400 || response.status === 403) return { ok: false, reason: "wrong" };
  if (!response.ok) return { ok: false, reason: "unavailable" };
  const result = (await response.json().catch(() => ({}))) as { redirect?: boolean; url?: string };
  return { ok: true, continueTo: result.redirect && result.url ? result.url : null };
}

export type ChangePasswordResult = { ok: true } | { ok: false; reason: "wrong" | "too-short" | "too-long" | "locked" | "unavailable" };

/**
 * Goes to better-auth's endpoint rather than a server function, so the change shares its rate limit
 * on guessing the current password.
 */
export async function changePassword(input: { currentPassword: string; newPassword: string; revokeOtherSessions: boolean }): Promise<ChangePasswordResult> {
  const response = await postJson("/api/auth/change-password", input);
  if (!response) return { ok: false, reason: "unavailable" };
  if (response.ok) return { ok: true };
  if (response.status === 429) return { ok: false, reason: "locked" };
  const { code } = (await response.json().catch(() => ({}))) as { code?: string };
  if (code === "INVALID_PASSWORD") return { ok: false, reason: "wrong" };
  if (code === "PASSWORD_TOO_SHORT") return { ok: false, reason: "too-short" };
  if (code === "PASSWORD_TOO_LONG") return { ok: false, reason: "too-long" };
  return { ok: false, reason: "unavailable" };
}

export async function postJson(path: string, body: unknown): Promise<Response | null> {
  try {
    return await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify(body),
    });
  } catch {
    return null;
  }
}
