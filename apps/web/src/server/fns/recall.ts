import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { NOTE_KINDS, NOTE_STATUSES } from "../db/schema.ts";
import { recall } from "../domain/recall.ts";
import { ownerOnly } from "./middleware.ts";
import { toRow } from "./rows.ts";

export const recallFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      query: z.string().trim().min(1).max(500),
      workspace: z.string().optional(),
      container: z.string().optional(),
      kind: z.enum(NOTE_KINDS).optional(),
      status: z.enum(NOTE_STATUSES).optional(),
      tag: z.string().max(64).optional(),
      trashed: z.boolean().optional(),
      limit: z.number().int().min(1).max(30).optional(),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const result = await recall(context.access, data);
    return {
      semantic: result.semantic,
      hits: result.hits.map((h) => ({ note: toRow(h.note), score: h.score, matchedBy: h.matchedBy })),
    };
  });
