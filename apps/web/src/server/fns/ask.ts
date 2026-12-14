import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { deleteAskThread, listAskThreads } from "../domain/ask-threads.ts";
import { ownerOnly } from "./middleware.ts";

export const listAskThreadsFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(({ context }) => listAskThreads(context.access));

export const deleteAskThreadFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1).max(64) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await deleteAskThread(context.access, data.id);
    return { ok: true as const };
  });
