import type { AuthContext } from "better-auth";

let settled: Promise<void> | undefined;

export function ensureOwner(ctx: AuthContext, email: string, password: string): Promise<void> {
  settled ??= converge(ctx, email.trim().toLowerCase(), password).catch((error: unknown) => {
    settled = undefined;
    throw error;
  });
  return settled;
}

async function converge(ctx: AuthContext, email: string, password: string): Promise<void> {
  if (!email || !password) throw new Error("OWNER_EMAIL and OWNER_PASSWORD must both be set");
  const db = ctx.internalAdapter;
  let user = (await db.findUserByEmail(email))?.user ?? null;
  if (!user) {
    const [existing] = await db.listUsers(1, 0, { field: "createdAt", direction: "asc" });
    user = existing
      ? await db.updateUser(existing.id, { email, emailVerified: true })
      : await db.createUser({ email, name: "Owner", emailVerified: true }, { method: "admin" });
  }
  const credential = await db.findCredentialAccount(user.id);
  if (!credential) {
    await db.linkAccount({ userId: user.id, providerId: "credential", accountId: user.id, password: await ctx.password.hash(password) });
    return;
  }
  const current = credential.password ? await ctx.password.verify({ hash: credential.password, password }) : false;
  if (!current) await db.updatePassword(user.id, await ctx.password.hash(password));
}
