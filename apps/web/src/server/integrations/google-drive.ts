import { z } from "zod";
import type { GoogleTokens } from "./google-auth.ts";
import { SigninRequiredError } from "./oauth.ts";
import { timeoutSignal } from "./types.ts";

export const DRIVE_API = "https://www.googleapis.com/drive/v3";
export const FOLDER_MIME = "application/vnd.google-apps.folder";

/** Every file field the sync reads, so a listing and a change carry what selector matching and the note header need. */
const FILE_FIELDS = "id,name,mimeType,modifiedTime,parents,driveId,sharedWithMeTime,ownedByMe,trashed,webViewLink,size,owners(displayName,emailAddress)";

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

const filePageSchema = z.object({ files: z.array(driveFileSchema).default([]), nextPageToken: z.string().optional() });

const changeSchema = z.object({
  /** `file` for a file; a shared-drive change has no `fileId`. */
  changeType: z.string().optional(),
  fileId: z.string().optional(),
  removed: z.boolean().default(false),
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
  ) {
    super(message);
  }
}

async function driveError(response: Response): Promise<DriveError> {
  const body = (await response.json().catch(() => ({}))) as { error?: { errors?: Array<{ reason?: string }>; status?: string } };
  const reason = body.error?.errors?.[0]?.reason ?? body.error?.status;
  const retry = response.status === 429 ? ` (retry after ${response.headers.get("retry-after") ?? "?"}s)` : "";
  return new DriveError(`Google Drive answered ${response.status}${reason ? ` ${reason}` : ""}${retry}`, response.status, reason);
}

/** One signed-in Drive session: bearer tokens, one refresh on a stale token, and plain errors. */
export class DriveClient {
  constructor(private readonly tokens: Pick<GoogleTokens, "access">) {}

  /** One Drive call; a 401 means the access token went stale early, so it refreshes once and tries again. Null on 404. */
  async call(path: string, params: Record<string, string | boolean | undefined> = {}): Promise<Response | null> {
    const url = new URL(`${DRIVE_API}${path}`);
    for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, String(value));
    const send = async (force: boolean) => fetch(url, { headers: { authorization: `Bearer ${await this.tokens.access(force)}` }, signal: timeoutSignal() });
    let response = await send(false);
    if (response.status === 401) {
      await response.body?.cancel();
      response = await send(true);
      if (response.status === 401) throw new SigninRequiredError("Google이 로그인을 거부했습니다. 설정 → 연결에서 다시 로그인하세요.");
    }
    if (response.status === 404) {
      await response.body?.cancel();
      return null;
    }
    if (!response.ok) throw await driveError(response);
    return response;
  }

  private async json<T>(path: string, params: Record<string, string | boolean | undefined>, schema: z.ZodType<T>): Promise<T | null> {
    const response = await this.call(path, params);
    return response ? schema.parse(await response.json()) : null;
  }

  /** The token that marks "now" in the change feed, taken before an import so nothing that changes during it is missed. */
  async startPageToken(): Promise<string> {
    const body = await this.json("/changes/startPageToken", { supportsAllDrives: true }, z.object({ startPageToken: z.string() }));
    if (!body) throw new DriveError("Google Drive has no change feed for this account", 404);
    return body.startPageToken;
  }

  /** One page of files the account can see, in My Drive, Shared with me, and the shared drives it belongs to. */
  async listFiles(query: string, pageToken: string | undefined, pageSize = 100) {
    return (
      (await this.json(
        "/files",
        { q: query, corpora: "allDrives", includeItemsFromAllDrives: true, supportsAllDrives: true, pageSize: String(pageSize), pageToken, fields: `nextPageToken,files(${FILE_FIELDS})` },
        filePageSchema,
      )) ?? { files: [] }
    );
  }

  async listChanges(pageToken: string, pageSize = 100): Promise<ChangePage | null> {
    return this.json(
      "/changes",
      {
        pageToken,
        pageSize: String(pageSize),
        includeRemoved: true,
        supportsAllDrives: true,
        includeItemsFromAllDrives: true,
        fields: `nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file(${FILE_FIELDS}))`,
      },
      changePageSchema,
    );
  }

  /** A file's metadata, or null when it is gone or not visible. */
  getFile(id: string, fields = "id,name,parents,driveId,mimeType"): Promise<DriveFile | null> {
    return this.json(`/files/${encodeURIComponent(id)}`, { supportsAllDrives: true, fields }, driveFileSchema);
  }

  /** The bytes of a Google-native file in another format. Drive refuses an export above 10 MB. */
  export(id: string, mimeType: string): Promise<Response | null> {
    return this.call(`/files/${encodeURIComponent(id)}/export`, { mimeType });
  }

  /** The stored bytes of a file Drive keeps as it is. */
  media(id: string): Promise<Response | null> {
    return this.call(`/files/${encodeURIComponent(id)}`, { alt: "media", supportsAllDrives: true });
  }
}
