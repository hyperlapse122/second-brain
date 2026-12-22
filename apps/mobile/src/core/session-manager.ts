import { ApiError, SIGNED_OUT } from "./api-error";
import { needsRefresh, type Tokens } from "./oauth";

export interface Session {
  origin: string;
  clientId: string;
  tokens: Tokens;
}

export interface SessionDeps {
  load(): Promise<Session | null>;
  /** Stores the session, or removes it when null. */
  save(session: Session | null): Promise<void>;
  /** Trades the refresh token for new tokens. */
  refresh(session: Session): Promise<Tokens>;
  changed(session: Session | null): void;
  now(): number;
}

export interface SessionManager {
  current(): Promise<Session | null>;
  signIn(session: Session): Promise<void>;
  signOut(): Promise<void>;
  /**
   * A session whose access token is good for at least `marginMs`. Pass `rejected` with the token the server refused,
   * so the token is renewed even though its expiry says it is fine. Throws `signed_out` when there is no session.
   */
  fresh(options?: { marginMs?: number; rejected?: string }): Promise<Session>;
}

const signedOut = () => new ApiError({ status: 401, code: SIGNED_OUT, message: "Signed out" });

/** The one owner of the tokens. Refresh tokens rotate, so only one refresh may be in flight. */
export function createSessionManager(deps: SessionDeps): SessionManager {
  let loaded: Promise<Session | null> | null = null;
  let refreshing: Promise<Session> | null = null;
  /** The newest session is not in storage yet: writing it failed. */
  let unsaved = false;
  /** Grows on every sign-in and sign-out, so a refresh that started before one cannot undo it. */
  let generation = 0;

  const store = async (session: Session | null) => {
    try {
      await deps.save(session);
      unsaved = false;
    } catch {
      unsaved = true;
    }
  };

  const current = async () => {
    loaded ??= deps.load().catch((error: unknown) => {
      loaded = null;
      throw error;
    });
    const asked = loaded;
    const session = await asked;
    // Not when a sign-in or sign-out came in between: that one has written what is newest.
    if (unsaved && loaded === asked) await store(session);
    return session;
  };

  /** Memory first: the server has already spent the old refresh token, so a failed write must not lose the new one. */
  const replace = async (session: Session | null) => {
    loaded = Promise.resolve(session);
    deps.changed(session);
    await store(session);
  };

  const refresh = async (session: Session, startedAt: number): Promise<Session> => {
    let tokens: Tokens;
    try {
      tokens = await deps.refresh(session);
    } catch (error) {
      // Only the server's own refusal ends the session: being offline does not.
      if (!(error instanceof ApiError) || error.code !== "invalid_grant") throw error;
      if (generation === startedAt) await replace(null);
      throw signedOut();
    }
    if (generation !== startedAt) throw signedOut();
    const next = { ...session, tokens };
    await replace(next);
    return next;
  };

  return {
    current,
    async signIn(session) {
      generation += 1;
      await replace(session);
    },
    async signOut() {
      generation += 1;
      await replace(null);
    },
    async fresh({ marginMs = 60_000, rejected } = {}) {
      const session = await current();
      if (!session) throw signedOut();
      const refused = rejected !== undefined && rejected === session.tokens.accessToken;
      if (!refused && !needsRefresh(session.tokens.expiresAt, deps.now(), marginMs)) return session;
      refreshing ??= refresh(session, generation).finally(() => {
        refreshing = null;
      });
      return refreshing;
    },
  };
}
