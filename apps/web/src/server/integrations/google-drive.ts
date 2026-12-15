import { z } from "zod";
import type { DriveListing } from "../../shared/drive.ts";
import { GOOGLE_NAME, type GoogleTokens } from "./google-auth.ts";
import { bearerCall } from "./oauth.ts";

export const DRIVE_API = "https://www.googleapis.com/drive/v3";
export const FOLDER_MIME = "application/vnd.google-apps.folder";

/** Every file field the sync reads, so a listing and a change carry what selector matching and the note header need. */
export const FILE_FIELDS = "id,name,mimeType,modifiedTime,parents,driveId,sharedWithMeTime,ownedByMe,trashed,webViewLink,size,owners(displayName,emailAddress)";

export const driveFileSchema = z.object({
  id: z.string(),
  name: z.string().default(""),
  mimeType: z.string().default(""),
  modifiedTime: z.string().default(""),
  parents: z.array(z.string()).default([]),
  driveId: z.string().optional(),
  sharedWithMeTime: z.string().optional(),
  ownedByMe: z.boolean().default(false),
  trashed: z.boolean().default(false),
  webViewLink: z.string().optional(),
  /** Bytes, as a decimal string; absent for Google-native files. */
  size: z.string().optional(),
  owners: z.array(z.object({ displayName: z.string().optional(), emailAddress: z.string().optional() })).default([]),
});
export type DriveFile = z.infer<typeof driveFileSchema>;

const filePageSchema = z.object({
  files: z.array(driveFileSchema).default([]),
  nextPageToken: z.string().optional(),
});

const changeSchema = z.object({
  /** `file` for a file; a shared-drive change has no `fileId`. */
  changeType: z.string().optional(),
  fileId: z.string().optional(),
  /** The shared drive a `drive` change is about. */
  driveId: z.string().optional(),
  removed: z.boolean().default(false),
  /** When the change happened; the feed lists changes oldest first, and a file keeps only its latest entry. */
  time: z.string(),
  file: driveFileSchema.optional(),
});
export type DriveChange = z.infer<typeof changeSchema>;

const changePageSchema = z.object({ changes: z.array(changeSchema).default([]), nextPageToken: z.string().optional(), newStartPageToken: z.string().optional() });
export type ChangePage = z.infer<typeof changePageSchema>;

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Google's machine-readable reason, such as `exportSizeLimitExceeded`. */
    readonly reason?: string,
    /** The request parameter Google blames, such as `pageToken`. */
    readonly location?: string,
  ) {
    super(message);
  }
}

async function driveError(response: Response): Promise<DriveError> {
  const body = (await response.json().catch(() => ({}))) as { error?: { errors?: Array<{ reason?: string; location?: string }>; status?: string } };
  const reason = body.error?.errors?.[0]?.reason ?? body.error?.status;
  const retry = response.status === 429 ? ` (retry after ${response.headers.get("retry-after") ?? "?"}s)` : "";
  return new DriveError(`Google Drive answered ${response.status}${reason ? ` ${reason}` : ""}${retry}`, response.status, reason, body.error?.errors?.[0]?.location);
}

const NOT_A_FOLDER = `mimeType != '${FOLDER_MIME}'`;

/** The query parameters that pick what a listing reads. A folder's listing keeps the folders, because the sync goes into them. */
function listingParams(listing: DriveListing): Record<string, string> {
  switch (listing.kind) {
    case "shared":
      return { q: `sharedWithMe = true and trashed = false and ${NOT_A_FOLDER}`, corpora: "user" };
    case "drive":
      return { q: `trashed = false and ${NOT_A_FOLDER}`, corpora: "drive", driveId: listing.id };
    case "folder":
      // A folder of a shared drive is listed completely only through that drive, and `corpora=user` may miss it.
      return { q: `'${listing.id}' in parents and trashed = false`, ...(listing.driveId ? { corpora: "drive", driveId: listing.driveId } : { corpora: "user" }) };
  }
}

/** One signed-in Drive session: bearer tokens, one refresh on a stale token, and plain errors. */
export class DriveClient {
  constructor(private readonly tokens: Pick<GoogleTokens, "access">) {}

  private url(path: string, params: Record<string, string | boolean | undefined>): URL {
    const url = new URL(`${DRIVE_API}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, String(value));
    return url;
  }

  /** One Drive call; a 404 is an error. */
  private call(path: string, params: Record<string, string | boolean | undefined> = {}): Promise<Response> {
    return bearerCall((force) => this.tokens.access(force), this.url(path, params), {}, { fail: driveError, provider: GOOGLE_NAME });
  }

  /** One Drive call for a resource that may be gone: null on 404. */
  private callOrNull(path: string, params: Record<string, string | boolean | undefined> = {}): Promise<Response | null> {
    return bearerCall((force) => this.tokens.access(force), this.url(path, params), {}, { fail: driveError, nullOn404: true, provider: GOOGLE_NAME });
  }

  private async json<T>(path: string, params: Record<string, string | boolean | undefined>, schema: z.ZodType<T>): Promise<T> {
    return schema.parse(await (await this.call(path, params)).json());
  }

  /** The token that marks "now" in the change feed, taken before an import so nothing that changes during it is missed. */
  async startPageToken(): Promise<string> {
    return (await this.json("/changes/startPageToken", { supportsAllDrives: true }, z.object({ startPageToken: z.string() }))).startPageToken;
  }

  /**
   * One page of one listing, oldest edit first: a file edited while the listing runs moves to the end, so no page
   * boundary can hide it, and the change feed applies the edit anyway. Drive documents `modifiedTime`, ascending or
   * `modifiedTime desc`, as the sort that is cheap on large collections and `createdTime` as the one to avoid there;
   * ascending is the one that keeps a page boundary from hiding an edit. None of the listings searches several
   * corpora, so Drive has no `incompleteSearch` to report.
   */
  async listFiles(listing: DriveListing, pageToken: string | undefined, pageSize = 100) {
    return this.json(
      "/files",
      {
        ...listingParams(listing),
        includeItemsFromAllDrives: true,
        supportsAllDrives: true,
        orderBy: "modifiedTime",
        pageSize: String(pageSize),
        pageToken,
        fields: `nextPageToken,files(${FILE_FIELDS})`,
      },
      filePageSchema,
    );
  }

  async listChanges(pageToken: string, pageSize = 100): Promise<ChangePage> {
    return this.json(
      "/changes",
      {
        pageToken,
        pageSize: String(pageSize),
        includeRemoved: true,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        fields: `nextPageToken,newStartPageToken,changes(changeType,driveId,fileId,removed,time,file(${FILE_FIELDS}))`,
      },
      changePageSchema,
    );
  }

  /** A file's metadata, or null when it is gone or not visible. */
  async getFile(id: string, fields = "id,name,parents,driveId,mimeType"): Promise<DriveFile | null> {
    const response = await this.callOrNull(`/files/${encodeURIComponent(id)}`, { supportsAllDrives: true, fields });
    return response ? driveFileSchema.parse(await response.json()) : null;
  }

  /** The bytes of a Google-native file in another format. Drive refuses an export above 10 MB. */
  export(id: string, mimeType: string): Promise<Response | null> {
    return this.callOrNull(`/files/${encodeURIComponent(id)}/export`, { mimeType });
  }

  /** The stored bytes of a file Drive keeps as it is. */
  media(id: string): Promise<Response | null> {
    return this.callOrNull(`/files/${encodeURIComponent(id)}`, { alt: "media", supportsAllDrives: true });
  }
}
