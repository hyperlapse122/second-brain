import { z } from "zod";
import type { OutboxItem } from "./outbox";

/**
 * One shared item as the native side wrote it: `share-queue/<key>/item.json`, with a file under
 * `share-queue/<key>/file/`. The iOS extension (`ShareQueue.swift`) and the Android activity
 * (`ShareReceiverActivity.kt`) write this shape.
 */
const queueItem = z.object({
  v: z.literal(1),
  key: z.uuid(),
  at: z.iso.datetime(),
  workspace: z.string().nullish(),
  source: z.string().max(40),
  content: z.string().nullish(),
  title: z.string().nullish(),
  url: z.string().max(2000).nullish(),
  file: z
    .object({
      name: z.string().min(1).refine((name) => !name.includes("/") && name !== "." && name !== ".."),
      mimeType: z.string(),
      size: z.number().int().nonnegative(),
    })
    .nullish(),
});

/** Where the item's file goes in the outbox, relative to the outbox directory. */
export const outboxFilePath = (key: string, name: string) => `${key}/${name}`;

/** Null when the record holds nothing that can be sent. */
export function outboxItemFromQueue(record: unknown): OutboxItem | null {
  const parsed = queueItem.safeParse(record);
  if (!parsed.success) return null;
  const { key, at, workspace, source, content, title, url, file } = parsed.data;
  const base = { key, at, workspace: workspace || null, source, state: { kind: "queued" as const }, attempts: 0 };
  if (file) {
    return {
      ...base,
      body: { type: "file", path: outboxFilePath(key, file.name), name: file.name, mimeType: file.mimeType, size: file.size, content: content || undefined, title: title || undefined },
    };
  }
  const text = content?.trim();
  if (!text) return null;
  return { ...base, body: { type: "text", content: text, title: title || undefined, url: url || undefined } };
}
