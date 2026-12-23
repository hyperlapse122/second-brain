import type { AuthContext } from "better-auth";
import { hmacSha256Hex } from "../lib/crypto.ts";

/**
 * Where the fingerprint of the last applied `OWNER_PASSWORD` lives. Only an HMAC keyed with
 * `BETTER_AUTH_SECRET` is stored, never the password.
 */
export interface AppliedPasswordStore {
  createCredential(userId: string, password: string): Promise<void>;
  rotateCredential(userId: string, previous: string | null, password: string): Promise<boolean>;
  read(): Promise<string | null>;
  write(fingerprint: string): Promise<void>;
}

type OwnerContext = Pick<AuthContext, "internalAdapter" | "password" | "secret">;

let settled = false;

export async function ensureOwner(ctx: OwnerContext, owner: { email: string; password: string }, store: AppliedPasswordStore): Promise<void> {
  if (settled) return;
  await convergeOwner(ctx, owner, store);
  settled = true;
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
    if (existing) {
      user = await db.updateUser(existing.id, { email, emailVerified: true });
    } else {
      try {
        user = await db.createUser({ email, name: "Owner", emailVerified: true }, { method: "admin" });
      } catch (error) {
        // Another sign-in can win the unique email insert.
        user = (await db.findUserByEmail(email))?.user ?? null;
        if (!user) throw error;
      }
    }
  }
  const fingerprint = await passwordFingerprint(ctx.secret, owner.password);
  const credential = await db.findCredentialAccount(user.id);
  if (!credential) {
    await store.createCredential(user.id, await ctx.password.hash(owner.password));
    await store.write(fingerprint);
    return;
  }
  if ((await store.read()) === fingerprint) return;
  // Before fingerprints existed, every start reset the password to OWNER_PASSWORD; such a credential
  // already matches, and only needs the fingerprint recorded.
  const matches = credential.password ? await ctx.password.verify({ hash: credential.password, password: owner.password }) : false;
  if (!matches) {
    const rotated = await store.rotateCredential(user.id, credential.password ?? null, await ctx.password.hash(owner.password));
    if (!rotated) {
      const current = await db.findCredentialAccount(user.id);
      if (!current?.password || !(await ctx.password.verify({ hash: current.password, password: owner.password }))) {
        throw new Error("Owner credential changed during password rotation");
      }
    }
  }
  await store.write(fingerprint);
}
