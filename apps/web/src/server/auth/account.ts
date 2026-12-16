import { forbidden, notFound } from "../domain/errors.ts";
import { getAuth, getPasskeyAuth } from "./auth.ts";

/**
 * The owner's account, managed only from a dashboard session: every call forwards the request's
 * headers, so better-auth resolves the session from the cookie and nothing here accepts a token.
 */

export interface PasskeyView {
  id: string;
  name: string | null;
  /** The password manager or platform that holds the passkey, when its AAGUID is well known. */
  provider: string | null;
  backedUp: boolean;
  createdAt: number | null;
}

export interface SessionView {
  id: string;
  current: boolean;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: number;
  lastSeenAt: number;
}

export interface AccountView {
  name: string;
  email: string;
  passkeys: PasskeyView[];
  sessions: SessionView[];
}

async function requireSession(headers: Headers) {
  const session = await getAuth().api.getSession({ headers });
  if (!session) throw forbidden("Sign in first");
  return session;
}

/**
 * better-auth's `/list-sessions` refuses a session older than `freshAge` (one day), so it would break
 * this page from the second day of a 30-day login. The tokens it guards never leave the server here.
 */
async function activeSessions(userId: string) {
  const { internalAdapter } = await getAuth().$context;
  return internalAdapter.listSessions(userId, { onlyActiveSessions: true });
}

export async function getAccount(headers: Headers): Promise<AccountView> {
  const [auth, { getAuthenticatorName }] = await Promise.all([getPasskeyAuth(), import("@better-auth/passkey")]);
  const { user, session } = await requireSession(headers);
  const [passkeys, sessions] = await Promise.all([auth.api.listPasskeys({ headers }), activeSessions(user.id)]);
  return {
    name: user.name,
    email: user.email,
    passkeys: passkeys
      .map((p) => ({
        id: p.id,
        name: p.name ?? null,
        provider: getAuthenticatorName(p.aaguid ?? undefined) ?? null,
        backedUp: p.backedUp,
        createdAt: p.createdAt ? new Date(p.createdAt).getTime() : null,
      }))
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)),
    sessions: sessions
      .map((s) => ({
        id: s.id,
        current: s.id === session.id,
        userAgent: s.userAgent ?? null,
        ipAddress: s.ipAddress ?? null,
        createdAt: new Date(s.createdAt).getTime(),
        lastSeenAt: new Date(s.updatedAt).getTime(),
      }))
      .sort((a, b) => Number(b.current) - Number(a.current) || b.lastSeenAt - a.lastSeenAt),
  };
}

export async function updateName(headers: Headers, name: string): Promise<void> {
  await getAuth().api.updateUser({ headers, body: { name } });
}

export async function renamePasskey(headers: Headers, id: string, name: string): Promise<void> {
  await (await getPasskeyAuth()).api.updatePasskey({ headers, body: { id, name } });
}

export async function deletePasskey(headers: Headers, id: string): Promise<void> {
  await (await getPasskeyAuth()).api.deletePasskey({ headers, body: { id } });
}

/** Session tokens stay on the server; the dashboard names a session by its id. */
export async function revokeSession(headers: Headers, id: string): Promise<void> {
  const { user } = await requireSession(headers);
  const target = (await activeSessions(user.id)).find((s) => s.id === id);
  if (!target) throw notFound("Session");
  await getAuth().api.revokeSession({ headers, body: { token: target.token } });
}

export async function revokeOtherSessions(headers: Headers): Promise<void> {
  await getAuth().api.revokeOtherSessions({ headers });
}
