import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { DREAM_STATUSES } from "../../shared/enums.ts";
import { DREAM_ACTIONS, listDreams, resolveDream } from "../domain/dreams/proposals.ts";
import { ownerOnly } from "./middleware.ts";

export const listDreamProposalsFn = createServerFn({ method: "GET" })
  .validator(z.object({ workspace: z.string().optional(), status: z.union([z.enum(DREAM_STATUSES), z.array(z.enum(DREAM_STATUSES))]).optional() }))
  .middleware([ownerOnly])
  .handler(({ context, data }) => listDreams(context.access, data));

export const resolveDreamProposalFn = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string().min(1), action: z.enum(DREAM_ACTIONS) }))
  .middleware([ownerOnly])
  .handler(({ context, data }) => resolveDream(context.access, data.id, data.action));
