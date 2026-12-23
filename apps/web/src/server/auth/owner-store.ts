import { and, eq, exists, isNull } from "drizzle-orm";
import { db } from "../db/client.ts";
import { account, session } from "../db/auth-schema.ts";
import { settings } from "../db/schema.ts";
import type { AppliedPasswordStore } from "./owner.ts";

const KEY = "owner_password_applied";

export const d1AppliedPasswordStore: AppliedPasswordStore = {
  async createCredential(userId, password) {
    // A stable primary key lets concurrent first sign-ins share one credential.
    await db().insert(account).values({
      id: `credential_${userId}`,
      userId,
      providerId: "credential",
      accountId: userId,
      password,
      updatedAt: new Date(),
    }).onConflictDoNothing({ target: account.id });
  },
  async rotateCredential(userId, previous, password) {
    const database = db();
    const unchanged = and(
      eq(account.userId, userId),
      eq(account.providerId, "credential"),
      previous === null ? isNull(account.password) : eq(account.password, previous),
    );
    // A late rotation must not revoke sessions opened after another request rotated the password.
    const [, updated] = await database.batch([
      database.delete(session).where(and(
        eq(session.userId, userId),
        exists(database.select({ id: account.id }).from(account).where(unchanged)),
      )),
      database.update(account).set({ password, updatedAt: new Date() }).where(unchanged).returning({ id: account.id }),
    ]);
    return updated.length > 0;
  },
  async read() {
    const row = await db().select().from(settings).where(eq(settings.key, KEY)).get();
    return typeof row?.value === "string" ? row.value : null;
  },
  async write(fingerprint) {
    await db()
      .insert(settings)
      .values({ key: KEY, value: fingerprint })
      .onConflictDoUpdate({ target: settings.key, set: { value: fingerprint, updatedAt: Date.now() } });
  },
};
