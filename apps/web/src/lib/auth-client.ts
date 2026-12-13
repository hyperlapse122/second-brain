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
  let response: Response;
  try {
    response = await fetch("/api/auth/sign-in/email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ email: input.email, password: input.password, rememberMe: true, oauth_query: input.oauthQuery }),
    });
  } catch {
    return { ok: false, reason: "unavailable" };
  }
  if (response.status === 429) return { ok: false, reason: "locked" };
  if (response.status === 401 || response.status === 400 || response.status === 403) return { ok: false, reason: "wrong" };
  if (!response.ok) return { ok: false, reason: "unavailable" };
  const body = (await response.json().catch(() => ({}))) as { redirect?: boolean; url?: string };
  return { ok: true, continueTo: body.redirect && body.url ? body.url : null };
}
