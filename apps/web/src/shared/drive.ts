import { z } from "zod";

/** A Drive file, folder, or shared-drive id: 10 to 128 letters, digits, `_` and `-`. */
export const DRIVE_ID = z.string().trim().regex(/^[A-Za-z0-9_-]{10,128}$/, "not a Drive id");

const sharedSource = z.object({ kind: z.literal("shared") });
const folderSource = z.object({ kind: z.literal("folder"), id: DRIVE_ID });
const driveSource = z.object({ kind: z.literal("drive"), id: DRIVE_ID });

/** One way to say which Drive files a row mirrors. A file is mirrored when any selector of the row matches it. */
export const driveSourceSchema = z.discriminatedUnion("kind", [
  /** Files shared with the owner by others. */
  sharedSource,
  /** Everything anywhere under a folder. */
  folderSource,
  /** Everything in a shared drive. */
  driveSource,
]);
export type DriveSource = z.infer<typeof driveSourceSchema>;

/**
 * One listing the sync reads: a selector, or a folder it met. A folder also says which shared drive it sits in,
 * because Drive lists a folder of a shared drive completely only through that drive: a drive id, `null` for a folder
 * outside any shared drive, and absent while unknown (a selected folder, until its listing starts).
 */
export const driveListingSchema = z.discriminatedUnion("kind", [sharedSource, folderSource.extend({ driveId: DRIVE_ID.nullable().optional() }), driveSource]);
export type DriveListing = z.infer<typeof driveListingSchema>;

export const driveSourcesSchema = z.array(driveSourceSchema).min(1).max(30);

/** What `updateIntegration` takes for a Google row: the new selectors, which replace the old ones whole. */
export const drivePatchSchema = z.object({ sources: driveSourcesSchema });
export type DrivePatch = z.infer<typeof drivePatchSchema>;

const FOLDER_PATH = /\/folders\/([^/?#]+)/;

const asDriveId = (candidate: string): string | null => {
  const parsed = DRIVE_ID.safeParse(candidate);
  return parsed.success ? parsed.data : null;
};

/** The pasted text as a URL, whether or not it carries `https://`; null when it is not one. */
function asUrl(text: string): URL | null {
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
}

/**
 * The id of the folder or shared drive in what the owner pasted: the id itself, a `/folders/<id>` URL (a shared drive's
 * root has the same shape), or an old `folderview?id=<id>` link, with or without `https://`. A file URL (`/d/<id>`) and
 * an `open?id=<id>` link, which Drive uses for files as much as for folders, name no folder, so they give null.
 */
export function parseDriveRef(input: string): string | null {
  const text = input.trim();
  const raw = asDriveId(text);
  if (raw) return raw;
  const url = asUrl(text);
  if (!url) return null;
  if (url.pathname === "/folderview") return asDriveId(url.searchParams.get("id") ?? "");
  return asDriveId(FOLDER_PATH.exec(url.pathname)?.[1] ?? "");
}
