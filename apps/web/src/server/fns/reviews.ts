import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { listNotes } from "../domain/notes.ts";
import { ownerOnly } from "./middleware.ts";

export const listReviewsFn = createServerFn({ method: "GET" })
  .validator(z.object({ workspace: z.string().optional() }))
  .middleware([ownerOnly])
  .handler(({ context, data }) => listNotes(context.access, { workspace: data.workspace, kind: "review", limit: 30 }));

export const generateReviewFn = createServerFn({ method: "POST" })
  .validator(z.object({ workspace: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    const { writeWeeklyReview } = await import("../domain/review.ts");
    const note = await writeWeeklyReview(context.access, data.workspace);
    return { noteId: note?.id ?? null };
  });
