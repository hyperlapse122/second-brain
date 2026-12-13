import { createServerFn } from "@tanstack/react-start";
import { brainImportSchema, importBrain } from "../domain/transfer.ts";
import { ownerOnly } from "./middleware.ts";

export const importBrainFn = createServerFn({ method: "POST" })
  .validator(brainImportSchema)
  .middleware([ownerOnly])
  .handler(({ context, data }) => importBrain(context.access, data));
