import { eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { pushSubscriptions } from "../db/schema.ts";
import { assertOwnerSession, type Access } from "../domain/access.ts";
import { newId } from "../lib/ids.ts";

export interface BrowserSubscription {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export async function saveSubscription(access: Access, sub: BrowserSubscription): Promise<void> {
  assertOwnerSession(access, "subscribe a device to notifications");
  await db()
    .insert(pushSubscriptions)
    .values({ id: newId("ps"), ...sub })
    .onConflictDoUpdate({ target: pushSubscriptions.endpoint, set: { p256dh: sub.p256dh, auth: sub.auth, failCount: 0 } });
}

export async function removeSubscription(access: Access, endpoint: string): Promise<void> {
  assertOwnerSession(access, "unsubscribe a device from notifications");
  await db().delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, endpoint));
}
