import { env } from "cloudflare:workers";
import { and, count, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { pushSubscriptions } from "../db/schema.ts";
import { invalid } from "../domain/errors.ts";
import { fromBase64Url } from "../lib/crypto.ts";
import { encryptPayload, loadVapidKeys, vapidAuthorization } from "./webpush.ts";

export interface PushMessage {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export interface PushResult {
  sent: number;
  failed: number;
  removed: number;
}

/** Each send is one subrequest; stay well under the Workers limit shared with the rest of a cron run. */
const MAX_SUBSCRIPTIONS = 20;
const MAX_FAILS = 5;

const appPath = (url: string) => (/^\/(?![/\\])/.test(url) ? url : "/");

export const pushConfigured = () => Boolean(env.VAPID_PRIVATE_KEY);

export async function vapidPublicKey(): Promise<string> {
  return (await loadVapidKeys(env.VAPID_PRIVATE_KEY)).publicKey;
}

export async function countSubscriptions(): Promise<number> {
  const row = await db().select({ n: count() }).from(pushSubscriptions).get();
  return row?.n ?? 0;
}

export async function assertCanNotify(): Promise<void> {
  if (!pushConfigured()) throw invalid("Push notifications are not configured on this deployment");
  if ((await countSubscriptions()) === 0) throw invalid("No device is subscribed to notifications");
}

async function incrementFailCount(id: string, known: number): Promise<void> {
  let current = known;
  for (let attempt = 0; attempt < 5; attempt++) {
    const updated = await db()
      .update(pushSubscriptions)
      .set({ failCount: current + 1 })
      .where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.failCount, current)))
      .returning({ id: pushSubscriptions.id })
      .get();
    if (updated) return;
    const row = await db().select({ failCount: pushSubscriptions.failCount }).from(pushSubscriptions).where(eq(pushSubscriptions.id, id)).get();
    if (!row) return;
    current = row.failCount;
  }
}

export async function broadcast(message: PushMessage): Promise<PushResult> {
  const result: PushResult = { sent: 0, failed: 0, removed: 0 };
  if (!pushConfigured()) return result;
  const keys = await loadVapidKeys(env.VAPID_PRIVATE_KEY);
  const subject = env.APP_ORIGIN.startsWith("https://") ? env.APP_ORIGIN : undefined;
  const body = new TextEncoder().encode(JSON.stringify({ ...message, url: appPath(message.url) }));
  const subs = await db().select().from(pushSubscriptions).limit(MAX_SUBSCRIPTIONS);
  for (const sub of subs) {
    try {
      const response = await fetch(sub.endpoint, {
        method: "POST",
        headers: {
          Authorization: await vapidAuthorization(keys, new URL(sub.endpoint).origin, subject),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: "86400",
          Urgency: "normal",
          ...(message.tag ? { Topic: message.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32) } : {}),
        },
        body: await encryptPayload({
          plaintext: body,
          uaPublic: fromBase64Url(sub.p256dh),
          authSecret: fromBase64Url(sub.auth),
        }),
      });
      await response.body?.cancel();
      if (response.ok) {
        result.sent++;
        await db().update(pushSubscriptions).set({ lastOkAt: Date.now(), failCount: 0 }).where(eq(pushSubscriptions.id, sub.id));
      } else if (response.status === 404 || response.status === 410 || sub.failCount + 1 >= MAX_FAILS) {
        result.removed++;
        await db().delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
      } else {
        throw new Error(`push service answered ${response.status}`);
      }
    } catch (error) {
      result.failed++;
      console.error("push failed", new URL(sub.endpoint).origin, error);
      await incrementFailCount(sub.id, sub.failCount);
    }
  }
  return result;
}
