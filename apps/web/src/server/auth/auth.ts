import { env } from "cloudflare:workers";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { betterAuth } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { db } from "../db/client.ts";
import * as schema from "../db/schema.ts";
import { fetchClientMetadataResource } from "./cimd-fetch.ts";
import { authOptions } from "./options.ts";
import { ensureOwner } from "./owner.ts";
import { d1AppliedPasswordStore } from "./owner-store.ts";

const DEV_ORIGIN = "http://localhost:5173";

function settings() {
  return {
    origin: env.APP_ORIGIN,
    secret: env.BETTER_AUTH_SECRET,
    devOrigins: import.meta.env.DEV ? [DEV_ORIGIN, "http://127.0.0.1:5173"] : [],
    database: drizzleAdapter(db(), { provider: "sqlite", schema }),
    fetchClientMetadataResource,
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path === "/sign-in/email") {
          await ensureOwner(ctx.context, { email: env.OWNER_EMAIL, password: env.OWNER_PASSWORD }, d1AppliedPasswordStore);
        }
      }),
    },
  };
}

const create = () => betterAuth(authOptions(settings(), [tanstackStartCookies()]));

async function createWithPasskeys() {
  const { passkey } = await import("@better-auth/passkey");
  // WebAuthn rejects IP addresses as relying parties, so dev passkeys work on localhost only.
  const rp = import.meta.env.DEV
    ? { rpID: "localhost", origin: [DEV_ORIGIN] }
    : { rpID: new URL(env.APP_ORIGIN).hostname, origin: [env.APP_ORIGIN] };
  return betterAuth(authOptions(settings(), [passkey(rp), tanstackStartCookies()]));
}

export type Auth = ReturnType<typeof create>;
export type PasskeyAuth = Awaited<ReturnType<typeof createWithPasskeys>>;

let instance: Auth | undefined;
let passkeyInstance: PasskeyAuth | undefined;

export function getAuth(): Auth {
  if (instance) return instance;
  const auth = create();
  // Callers await the original context. Only publish it once initialization succeeds.
  void auth.$context.then(() => { instance ??= auth; }, () => {});
  return auth;
}

/**
 * Same database and secret as `getAuth`, plus the passkey plugin. WebAuthn verification is about half
 * of better-auth's server code, so only passkey routes and the account page load it.
 */
export async function getPasskeyAuth(): Promise<PasskeyAuth> {
  if (passkeyInstance) return passkeyInstance;
  const auth = await createWithPasskeys();
  await auth.$context;
  passkeyInstance = auth;
  return auth;
}
