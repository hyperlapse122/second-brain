import { env } from "cloudflare:workers";
import { readCapped } from "../lib/read-capped.ts";
import { GraphClient, GraphError } from "./graph-client.ts";
import { MAX_ATTACHMENT_BYTES, readAttachments, TOO_LARGE, type MarkdownConverter } from "./mail/attachments.ts";
import { openMip } from "./mail/mip-binding.ts";
import type { MipResolver } from "./mail/mip.ts";
import { GRAPH } from "./m365-graph.ts";
import { coversScopes, FILE_SCOPE } from "./m365-auth.ts";
import { openM365Session } from "./m365-session.ts";

const NO_FILE_ACCESS = "this Microsoft 365 sign-in has not been granted file access; sign in again to allow it";
const CANNOT_OPEN = "this Microsoft 365 account cannot open that file, for example because it belongs to another organization or was not shared with it";

/** A linked file as a reader gets it, or the reason it was not read. */
export type LinkedFileResult = { state: "found"; name: string; text: string } | { state: "unavailable"; reason: string };

/** Whether a link points at OneDrive or SharePoint, the only places a Microsoft 365 sign-in can read a file from. */
export function isDriveUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase();
  return host === "onedrive.live.com" || host === "1drv.ms" || host.endsWith(".sharepoint.com");
}

/** The `/shares` path segment for a sharing URL: unpadded base64url behind `u!`. */
export function shareToken(url: string): string {
  const bytes = new TextEncoder().encode(url);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `u!${btoa(binary).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-")}`;
}

interface DriveItem {
  name: string;
  size?: number;
  file?: { mimeType?: string };
}

export interface FileReader {
  graph: GraphClient;
  converter?: MarkdownConverter | undefined;
  mip: MipResolver;
  /** Whether the stored sign-in was granted file access. Read after Graph refuses, so a refresh that widened the scope counts. */
  grantsFiles: () => boolean;
}

/** Reads the file a OneDrive or SharePoint link names. A folder, a file over the size cap, or a link the account cannot open is `unavailable`. */
export async function readDriveFile(url: string, reader: FileReader): Promise<LinkedFileResult> {
  try {
    return await fetchDriveFile(url, reader);
  } catch (error) {
    // Graph answers 403 both to a token without `Files.Read.All` (a login from before file access was asked for) and to a file the account may not open.
    if (error instanceof GraphError && error.status === 403) return { state: "unavailable", reason: reader.grantsFiles() ? CANNOT_OPEN : NO_FILE_ACCESS };
    throw error;
  }
}

async function fetchDriveFile(url: string, { graph, converter, mip }: FileReader): Promise<LinkedFileResult> {
  const item = `${GRAPH}/shares/${shareToken(url)}/driveItem`;
  const meta = await graph.json<DriveItem>(`${item}?$select=name,size,file`);
  if (!meta) return { state: "unavailable", reason: "the file was not found, or this Microsoft 365 account cannot open it" };
  if (!meta.file) return { state: "unavailable", reason: "the link is a folder, not a file" };
  if ((meta.size ?? 0) > MAX_ATTACHMENT_BYTES) return { state: "unavailable", reason: `${meta.name}: ${TOO_LARGE}` };
  const response = await graph.call(`${item}/content`);
  const bytes = response && (await readCapped(response, MAX_ATTACHMENT_BYTES));
  if (!bytes) return { state: "unavailable", reason: response ? `${meta.name}: ${TOO_LARGE}` : "the file was not found, or this Microsoft 365 account cannot open it" };
  const [outcome] = await readAttachments([{ name: meta.name, mimeType: meta.file.mimeType ?? "application/octet-stream", bytes }], { converter, mip });
  if (outcome?.kind !== "text") return { state: "unavailable", reason: `${meta.name}: ${outcome?.kind === "skipped" ? outcome.note : "could not be read as text"}` };
  return { state: "found", name: meta.name, text: outcome.markdown };
}

/** Reads a linked file through the workspace's Microsoft 365 sign-in. Throws when Graph cannot be reached. */
export async function readLinkedDriveFile(workspaceId: string, url: string): Promise<LinkedFileResult> {
  const session = await openM365Session(workspaceId);
  if (!session) return { state: "unavailable", reason: "this workspace has no Microsoft 365 sign-in that can read files (it is paused or needs to sign in again)" };
  return readDriveFile(url, { graph: new GraphClient(session.tokens), converter: env.AI, mip: () => openMip(workspaceId), grantsFiles: () => coversScopes(session.tokens.grantedScope, FILE_SCOPE) });
}
