import { expect, it, vi } from "vitest";
import { account, session, user } from "../db/auth-schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import { d1AppliedPasswordStore } from "./owner-store.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));

it("keeps one credential when first sign-ins race", async () => {
  const { db, sqlite } = testDb();
  state.db = db;
  try {
    await db.insert(user).values({ id: "owner", name: "Owner", email: "owner@example.com" });
    await Promise.all(["hash1", "hash2"].map((hash) => d1AppliedPasswordStore.createCredential("owner", hash)));
    expect(await db.select().from(account)).toMatchObject([{ userId: "owner", providerId: "credential", password: "hash1" }]);
  } finally {
    sqlite.close();
  }
});

it("preserves a new session when a second rotation observed the old password", async () => {
  const { db, sqlite } = testDb();
  state.db = db;
  try {
    await db.insert(user).values({ id: "owner", name: "Owner", email: "owner@example.com" });
    await d1AppliedPasswordStore.createCredential("owner", "old");
    const signIn = (id: string) => db.insert(session).values({
      id, token: id, userId: "owner", expiresAt: new Date(Date.now() + 60000), updatedAt: new Date(),
    });
    await signIn("before");
    expect(await d1AppliedPasswordStore.rotateCredential("owner", "old", "new")).toBe(true);
    await signIn("after");
    expect(await d1AppliedPasswordStore.rotateCredential("owner", "old", "late")).toBe(false);
    expect(await db.select().from(session)).toMatchObject([{ id: "after" }]);
    expect(await db.select().from(account)).toMatchObject([{ password: "new" }]);
  } finally {
    sqlite.close();
  }
});
