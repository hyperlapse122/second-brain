import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { brief } from "../domain/brief.ts";
import { ownerOnly } from "./middleware.ts";
import { toRow } from "./rows.ts";

export const getBriefFn = createServerFn({ method: "GET" })
  .validator(z.object({ workspace: z.string().optional() }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const b = await brief(context.access, data.workspace);
    return {
      ...b,
      overdue: b.overdue.map(toRow),
      upcoming: b.upcoming.map(toRow),
      inbox: { count: b.inbox.count, oldest: b.inbox.oldest.map(toRow) },
      latestReview: b.latestReview ? toRow(b.latestReview) : null,
    };
  });
