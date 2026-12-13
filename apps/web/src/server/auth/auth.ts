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

function create() {
  return betterAuth(
    authOptions({
      origin: env.APP_ORIGIN,
      secret: env.BETTER_AUTH_SECRET,
      devOrigins: import.meta.env.DEV ? ["http://localhost:5173", "http://127.0.0.1:5173"] : [],
      database: drizzleAdapter(db(), { provider: "sqlite", schema }),
      fetchClientMetadataResource,
      hooks: {
        before: createAuthMiddleware(async (ctx) => {
          if (ctx.path === "/sign-in/email") await ensureOwner(ctx.context, env.OWNER_EMAIL, env.OWNER_PASSWORD);
        }),
      },
      extraPlugins: [tanstackStartCookies()],
    }),
  );
}

export type Auth = ReturnType<typeof create>;

let instance: Auth | undefined;

export function getAuth(): Auth {
  instance ??= create();
  return instance;
}
