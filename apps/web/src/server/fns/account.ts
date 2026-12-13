import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { z } from "zod";
import { ownerOnly } from "./middleware.ts";

const account = () => import("../auth/account.ts");
const headers = () => getRequest().headers;

export const getAccountFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(async () => (await account()).getAccount(headers()));

export const updateNameFn = createServerFn({ method: "POST" })
  .validator(z.object({ name: z.string().trim().min(1).max(80) }))
  .middleware([ownerOnly])
  .handler(async ({ data }) => {
    await (await account()).updateName(headers(), data.name);
    return { ok: true as const };
  });

export const renamePasskeyFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(80) }))
  .middleware([ownerOnly])
  .handler(async ({ data }) => {
    await (await account()).renamePasskey(headers(), data.id, data.name);
    return { ok: true as const };
  });

export const deletePasskeyFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ data }) => {
    await (await account()).deletePasskey(headers(), data.id);
    return { ok: true as const };
  });

export const revokeSessionFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ data }) => {
    await (await account()).revokeSession(headers(), data.id);
    return { ok: true as const };
  });

export const revokeOtherSessionsFn = createServerFn({ method: "POST" })
  .middleware([ownerOnly])
  .handler(async () => {
    await (await account()).revokeOtherSessions(headers());
    return { ok: true as const };
  });
