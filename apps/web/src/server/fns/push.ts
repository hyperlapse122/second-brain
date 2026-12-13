import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { removeSubscription, saveSubscription } from "../push/subscriptions.ts";
import { ownerOnly } from "./middleware.ts";

export const getPushConfigFn = createServerFn({ method: "GET" })
  .middleware([ownerOnly])
  .handler(async () => {
    const send = await import("../push/send.ts");
    if (!send.pushConfigured()) return { configured: false as const, publicKey: null, subscriptions: 0 };
    return { configured: true as const, publicKey: await send.vapidPublicKey(), subscriptions: await send.countSubscriptions() };
  });

export const subscribePushFn = createServerFn({ method: "POST" })
  .validator(
    z.object({
      endpoint: z.url().refine((u) => u.startsWith("https://"), "Push endpoints are https"),
      p256dh: z.string().min(80).max(120),
      auth: z.string().min(16).max(40),
    }),
  )
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await saveSubscription(context.access, data);
    return { ok: true as const };
  });

export const unsubscribePushFn = createServerFn({ method: "POST" })
  .validator(z.object({ endpoint: z.string().min(1) }))
  .middleware([ownerOnly])
  .handler(async ({ context, data }) => {
    await removeSubscription(context.access, data.endpoint);
    return { ok: true as const };
  });

export const sendTestPushFn = createServerFn({ method: "POST" })
  .middleware([ownerOnly])
  .handler(async () => {
    const { assertCanNotify, broadcast } = await import("../push/send.ts");
    await assertCanNotify();
    return broadcast({ title: "Second Brain", body: "테스트 알림입니다.", url: "/", tag: "test" });
  });
