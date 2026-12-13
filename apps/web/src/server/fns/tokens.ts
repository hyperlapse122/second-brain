import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { createToken, listTokens, revokeToken } from "../domain/tokens.ts";
import { ownerOnly } from "./middleware.ts";

export const listTokensFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(({ context }) => listTokens(context.access));

export const createTokenFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      name: z.string().min(1).max(80),
      workspaceIds: z.array(z.string()).nullable(),
      defaultWorkspaceId: z.string().min(1),
    }),
  )
  .middleware([ownerOnly])
  .handler(({ context, data }) =>
    createToken(context.access, { name: data.name, workspaces: data.workspaceIds, defaultWorkspace: data.defaultWorkspaceId }),
  );

export const revokeTokenFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await revokeToken(context.access, data.id);
    return { ok: true as const };
  });
