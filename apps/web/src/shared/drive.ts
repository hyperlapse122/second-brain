import { z } from "zod";

/** A Drive file, folder, or shared-drive id: the URL-safe characters Google issues, never short enough to be a typo. */
export const DRIVE_ID = z.string().trim().regex(/^[A-Za-z0-9_-]{10,128}$/, "not a Drive id");

/** One way to say which Drive files a row mirrors. A file is mirrored when any selector of the row matches it. */
export const driveSourceSchema = z.discriminatedUnion("kind", [
  /** Files shared with the owner by others. */
  z.object({ kind: z.literal("shared") }),
  /** Everything anywhere under a folder. */
  z.object({ kind: z.literal("folder"), id: DRIVE_ID }),
  /** Everything in a shared drive. */
  z.object({ kind: z.literal("drive"), id: DRIVE_ID }),
]);
export type DriveSource = z.infer<typeof driveSourceSchema>;

export const driveSourcesSchema = z.array(driveSourceSchema).min(1).max(30);

/** What `updateIntegration` takes for a Google row: the new selectors, which replace the old ones whole. */
export const drivePatchSchema = z.object({ sources: driveSourcesSchema });
export type DrivePatch = z.infer<typeof drivePatchSchema>;

/** The Drive id in what the owner pasted: a folder or drive URL (`/folders/<id>`, `?id=<id>`) or the id itself. Null when it is neither. */
export function parseDriveRef(input: string): string | null {
  const text = input.trim();
  const url = URL.parse(text);
  const candidate = url ? (url.searchParams.get("id") ?? /\/(?:folders|d)\/([^/?#]+)/.exec(url.pathname)?.[1] ?? "") : text;
  const parsed = DRIVE_ID.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}
