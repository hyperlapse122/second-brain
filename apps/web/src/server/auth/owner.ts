import type { AuthContext } from "better-auth";
import { hmacSha256Hex } from "../lib/crypto.ts";

/**
 * Where the fingerprint of the last applied `OWNER_PASSWORD` lives. Only an HMAC keyed with
 * `BETTER_AUTH_SECRET` is stored, never the password.
 */
export interface AppliedPasswordStore {
  read(): Promise<string | null>;
  write(fingerprint: string): Promise<void>;
}

type OwnerContext = Pick<AuthContext, "internalAdapter" | "password" | "secret">;

let settled: Promise<void> | undefined;

export function ensureOwner(ctx: OwnerContext, owner: { email: string; password: string }, store: AppliedPasswordStore): Promise<void> {
  settled ??= convergeOwner(ctx, owner, store).catch((error: unknown) => {
    settled = undefined;
    throw error;
  });
  return settled;
}

export const passwordFingerprint = (secret: string, password: string) => hmacSha256Hex(secret, `owner-password:${password}`);

/**
 * `OWNER_EMAIL` is authoritative for the owner's email. `OWNER_PASSWORD` is a bootstrap and recovery
 * secret: it becomes the password when the credential is created, and again only when its value
 * differs from the one last applied. A password changed in the dashboard therefore survives restarts
 * and deploys, and rotating the secret resets it and signs every session out.
 */
export async function convergeOwner(ctx: OwnerContext, owner: { email: string; password: string }, store: AppliedPasswordStore): Promise<void> {
  const email = owner.email.trim().toLowerCase();
  if (!email || !owner.password) throw new Error("OWNER_EMAIL and OWNER_PASSWORD must both be set");
  const db = ctx.internalAdapter;
  let user = (await db.findUserByEmail(email))?.user ?? null;
  if (!user) {
    const [existing] = await db.listUsers(1, 0, { field: "createdAt", direction: "asc" });
    user = existing
      ? await db.updateUser(existing.id, { email, emailVerified: true })
      : await db.createUser({ email, name: "Owner", emailVerified: true }, { method: "admin" });
  }
  const fingerprint = await passwordFingerprint(ctx.secret, owner.password);
  const credential = await db.findCredentialAccount(user.id);
  if (!credential) {
    await db.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: await ctx.password.hash(owner.password) });
    await store.write(fingerprint);
    return;
  }
  if ((await store.read()) === fingerprint) return;
  // Before fingerprints existed, every start reset the password to OWNER_PASSWORD; such a credential
  // already matches, and only needs the fingerprint recorded.
  const matches = credential.password ? await ctx.password.verify({ hash: credential.password, password: owner.password }) : false;
  if (!matches) {
    await db.updatePassword(user.id, await ctx.password.hash(owner.password));
    await db.deleteUserSessions(user.id);
  }
  await store.write(fingerprint);
}
