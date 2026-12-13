import { eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { settings } from "../db/schema.ts";
import type { AppliedPasswordStore } from "./owner.ts";

const KEY = "owner_password_applied";

export const d1AppliedPasswordStore: AppliedPasswordStore = {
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
