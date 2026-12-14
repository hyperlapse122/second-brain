import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/server.ts" with { type: "cf-worker" };
import { CRON } from "./src/shared/cron.ts";

const env = process.env;
const hostname = env.BRAIN_HOSTNAME ?? "brain.localhost";
const workerName = env.BRAIN_WORKER_NAME ?? "second-brain";

export default defineConfig({
  accountId: env.CLOUDFLARE_ACCOUNT_ID,
  worker: {
    name: workerName,
    entrypoint,
    compatibilityDate: "2026-12-13",
    compatibilityFlags: ["nodejs_compat"],
    domains: env.BRAIN_HOSTNAME ? [hostname] : [],
    workersDev: false,
    observability: { enabled: true },
    env: {
      DB: bindings.d1({ name: `${workerName}-db`, id: env.BRAIN_D1_ID }),
      VECTORIZE: bindings.vectorize({ name: `${workerName}-vectors` }),
      AI: bindings.ai(),
      BROWSER: bindings.browser(),
      APP_ORIGIN: bindings.text(`https://${hostname}`),
      INBOUND_EMAIL: bindings.text(env.BRAIN_INBOUND_EMAIL ?? ""),
      OWNER_EMAIL: bindings.text(env.BRAIN_OWNER_EMAIL ?? ""),
      OWNER_PASSWORD: bindings.secret(),
      BETTER_AUTH_SECRET: bindings.secret(),
      ENCRYPTION_KEY: bindings.secret(),
      ANTHROPIC_API_KEY: bindings.secret(),
      VAPID_PRIVATE_KEY: bindings.secret(),
    },
    triggers: [
      ...Object.values(CRON).map((schedule) => triggers.scheduled({ schedule })),
      ...(env.BRAIN_INBOUND_EMAIL ? [triggers.email({ addresses: [env.BRAIN_INBOUND_EMAIL] })] : []),
    ],
  },
});
