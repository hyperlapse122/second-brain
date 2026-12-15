import { env } from "cloudflare:workers";
import { and, eq, ne } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrations } from "../db/schema.ts";
import { decryptString } from "../lib/crypto.ts";

const OUTLOOK_HOSTS: ReadonlySet<string> = new Set(["outlook.office365.com", "outlook.office.com", "outlook.live.com"]);

const isOutlookFeed = (feedUrl: string): boolean => {
  try {
    return OUTLOOK_HOSTS.has(new URL(feedUrl.trim().replace(/^webcal/i, "https")).hostname.toLowerCase());
  } catch {
    return false;
  }
};

/** Whether the workspace already mirrors an Outlook calendar through a live iCal row. */
export async function hasOutlookIcalFeed(workspaceId: string): Promise<boolean> {
  const rows = await db()
    .select({ secretEnc: integrations.secretEnc })
    .from(integrations)
    .where(and(eq(integrations.workspaceId, workspaceId), eq(integrations.provider, "ical"), ne(integrations.status, "paused")));
  for (const { secretEnc } of rows) {
    if (!secretEnc) continue;
    try {
      if (isOutlookFeed(await decryptString(env.ENCRYPTION_KEY, secretEnc))) return true;
    } catch (error) {
      console.error("outlook ical check: skipped a feed row that does not decrypt", error);
    }
  }
  return false;
}
