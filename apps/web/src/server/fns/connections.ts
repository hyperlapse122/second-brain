import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { listConnections, revokeConnection } from "../auth/grants.ts";
import { ownerOnly } from "./middleware.ts";

export const listConnectionsFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(({ context }) => listConnections(context.access));

export const revokeConnectionFn = createServerFn({ method: "POST" })
  .validator(z.object({ clientId: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await revokeConnection(context.access, data.clientId);
    return { ok: true as const };
  });
