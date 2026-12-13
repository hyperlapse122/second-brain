import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { INTEGRATION_PROVIDERS } from "../db/schema.ts";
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
      secret: z.string().min(1).max(4000),
      config: z.record(z.string(), z.unknown()).default({}),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await import("../integrations/service.ts")).createIntegration(context.access, data));

export const syncIntegrationFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await import("../integrations/service.ts")).syncIntegration(context.access, data.id));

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
  .middleware([ownerOnly])
  .handler(async ({ context }) => {
    const { env } = await import("cloudflare:workers");
    const { getInboundSettings } = await import("../integrations/settings.ts");
    return { address: env.INBOUND_EMAIL, settings: await getInboundSettings(context.access) };
  });

export const saveInboundSettingsFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      allow: z.array(z.string()).max(50),
      workspaceId: z.string().min(1).nullable(),
      containerId: z.string().min(1).nullable(),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { saveInboundSettings } = await import("../integrations/settings.ts");
    return saveInboundSettings(context.access, { allow: data.allow, workspace: data.workspaceId, container: data.containerId });
  });
