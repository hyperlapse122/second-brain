import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { ownerOnly } from "./middleware.ts";

const id = z.string().min(1);
const load = () => import("../tools/mcp-servers.ts");

export const getToolsStatusFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(async ({ context }) => {
    const [{ hasBrowser }, { hasLlm }, { listMcpServers }] = await Promise.all([import("../tools/web.ts"), import("../ai/llm.ts"), load()]);
    return { browser: hasBrowser(), llm: hasLlm(), servers: await listMcpServers(context.access) };
  });

const origin = () => new URL(getRequest().url).origin;

export const createMcpServerFn = createServerFn({ method: "POST" })
  .validator(
    z.discriminatedUnion("auth", [
      z.object({
        auth: z.literal("headers"),
        name: z.string().trim().max(40),
        url: z.string().trim().min(1).max(500),
        headers: z.record(z.string().max(64), z.string().max(4000)).default({}),
      }),
      z.object({
        auth: z.literal("oauth"),
        name: z.string().trim().max(40),
        url: z.string().trim().min(1).max(500),
        scope: z.string().trim().max(500).optional(),
      }),
    ]),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await load()).createMcpServer(context.access, data, origin()));

export const startMcpLoginFn = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await load()).startMcpLogin(context.access, data.id, origin()));

export const inspectMcpServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => (await load()).inspectMcpServer(context.access, data.id));

export const updateMcpServerFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      id,
      enabled: z.boolean().optional(),
      allowedTools: z.array(z.string().min(1).max(128)).max(100).optional(),
      workspaces: z.array(z.string().min(1)).max(50).nullable().optional(),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data: { id, ...patch } }) => (await load()).updateMcpServer(context.access, id, patch));

export const deleteMcpServerFn = createServerFn({ method: "POST" })
  .validator(z.object({ id }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await (await load()).deleteMcpServer(context.access, data.id);
    return { ok: true as const };
  });
