import { z } from "zod";
import { driveSourcesSchema } from "../../shared/drive.ts";

/** Plain `integrations.config` of a Google row: the account, and which Drive files it mirrors. There is no secret in it. */
export const googleConfigSchema = z.object({
  /** Set at login from the signed-in account. */
  email: z.string().optional(),
  label: z.string().default(""),
  sources: driveSourcesSchema.default([{ kind: "shared" }]),
});
export type GoogleConfig = z.infer<typeof googleConfigSchema>;
