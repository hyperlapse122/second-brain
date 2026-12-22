import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { ACCOUNT_PROVIDERS } from "../../shared/enums.ts";
import { INTEGRATION_PROVIDERS } from "../db/schema.ts";
import { settingsPatchShape } from "../integrations/settings-table.ts";
import { ownerOnly } from "./middleware.ts";

export const listIntegrationsFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(async ({ context }) => (await import("../integrations/service.ts")).listIntegrations(context.access));

export const createIntegrationFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      provider: z.enum(INTEGRATION_PROVIDERS),
      name: z.string().trim().max(80),
      workspace: z.string().min(1),
      container: z.string().nullable().optional(),
      // Empty for a source that signs in through OAuth.
      secret: z.string().max(4000).default(""),
      config: z.record(z.string(), z.unknown()).default({}),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await import("../integrations/service.ts")).createIntegration(context.access, data));

export const syncIntegrationFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await import("../integrations/service.ts")).syncIntegration(context.access, data.id));

export const updateIntegrationFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(80).optional(), ...settingsPatchShape }))
  .middleware([ownerOnly])
  .handler(async ({ context, data: { id, ...patch } }) => (await import("../integrations/service.ts")).updateIntegration(context.access, id, patch));

export const startIntegrationLoginFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { startIntegrationLogin } = await import("../integrations/integration-login.ts");
    return startIntegrationLogin(context.access, data.id, new URL(getRequest().url).origin);
  });

export const listAccountsFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(async ({ context }) => (await import("../integrations/accounts.ts")).listAccounts(context.access));

export const listGithubOwnersFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(async ({ context }) => (await import("../integrations/github-owners.ts")).listGithubOwners(context.access));

export const startAccountLoginFn = createServerFn({ method: "POST" })
  .validator(z.object({ provider: z.enum(ACCOUNT_PROVIDERS) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { startAccountLogin } = await import("../integrations/integration-login.ts");
    return startAccountLogin(context.access, data.provider, new URL(getRequest().url).origin);
  });

export const disconnectAccountFn = createServerFn({ method: "POST" })
  .validator(z.object({ provider: z.enum(ACCOUNT_PROVIDERS) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await (await import("../integrations/accounts.ts")).disconnectAccount(context.access, data.provider);
    return { ok: true as const };
  });

export const pauseIntegrationFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1), paused: z.boolean() }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await (await import("../integrations/service.ts")).setIntegrationPaused(context.access, data.id, data.paused);
    return { ok: true as const };
  });

export const deleteIntegrationFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await (await import("../integrations/service.ts")).deleteIntegration(context.access, data.id);
    return { ok: true as const };
  });

export const getInboundSettingsFn = createServerFn({ method: "GET" })
  .validator(z.object({ workspaceId: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { env } = await import("cloudflare:workers");
    const { getInboundSettings } = await import("../integrations/settings.ts");
    return { address: env.INBOUND_EMAIL, settings: await getInboundSettings(context.access, data.workspaceId) };
  });

export const saveInboundSettingsFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      workspaceId: z.string().min(1),
      allow: z.array(z.string()).max(50),
      containerId: z.string().min(1).nullable(),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { saveInboundSettings } = await import("../integrations/settings.ts");
    return saveInboundSettings(context.access, { workspace: data.workspaceId, allow: data.allow, container: data.containerId });
  });
