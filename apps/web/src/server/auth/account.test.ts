import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { passkey } from "@better-auth/passkey";
import { describe, expect, it, vi } from "vitest";

const DAY_MS = 86_400_000;
const db: Record<string, unknown[]> = { user: [], session: [], account: [], verification: [], passkey: [] };
const auth = betterAuth({
  baseURL: "http://localhost:3000",
  secret: "test-secret-test-secret-test-secret",
  database: memoryAdapter(db),
  emailAndPassword: { enabled: true },
  session: { expiresIn: 30 * 86_400, cookieCache: { enabled: false } },
  plugins: [passkey({ rpID: "localhost", origin: ["http://localhost:3000"] })],
});

vi.mock("./auth.ts", () => ({ getAuth: () => auth, getPasskeyAuth: async () => auth }));
const { getAccount, revokeSession } = await import("./account.ts");

/** Signs in, then backdates every session so it is `ageDays` old, as a browser that stayed logged in would be. */
async function signedIn(ageDays: number) {
  for (const k of Object.keys(db)) db[k] = [];
  await auth.api.signUpEmail({ body: { email: "owner@example.com", password: "a-long-password", name: "Owner" } });
  const res = await auth.api.signInEmail({ body: { email: "owner@example.com", password: "a-long-password" }, asResponse: true });
  for (const s of db.session as { createdAt: Date }[]) s.createdAt = new Date(Date.now() - ageDays * DAY_MS);
  const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  return new Headers({ cookie });
}

describe("account page", () => {
  it("lists sessions for a login older than better-auth's one-day freshness window", async () => {
    const headers = await signedIn(2);
    const account = await getAccount(headers);
    expect(account.sessions).toHaveLength(2); // sign-up's session and this sign-in's
    expect(account.sessions.filter((s) => s.current)).toHaveLength(1);
  });

  it("revokes another device from a two-day-old login", async () => {
    const headers = await signedIn(2);
    const other = (await getAccount(headers)).sessions.find((s) => !s.current)!;
    await revokeSession(headers, other.id);
    expect((await getAccount(headers)).sessions.map((s) => s.id)).not.toContain(other.id);
  });
});
