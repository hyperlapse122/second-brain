import { z } from "zod";
import { fileName } from "./file-name";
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
  url: z.string().nullish(),
  file: z
    .object({
      /** The name on disk, under `file/`. */
      name: z.string().min(1).refine((name) => !name.includes("/") && name !== "." && name !== ".."),
      mimeType: z.string(),
      size: z.number().int().nonnegative(),
    })
    .nullish(),
});

export const MAX_URL_CHARS = 2000;

/** Where the item's file goes in the outbox, relative to the outbox directory. */
export const outboxFilePath = (key: string, name: string) => `${key}/${name}`;

/** Null when the record holds nothing that can be sent. */
export function outboxItemFromQueue(record: unknown): OutboxItem | null {
  const parsed = queueItem.safeParse(record);
  if (!parsed.success) return null;
  const { key, at, workspace, source, content, title, url, file } = parsed.data;
  const base = { key, at, workspace: workspace || null, source, state: { kind: "queued" as const }, attempts: 0, refusals: 0 };
  if (file) {
    return {
      ...base,
      body: {
        type: "file",
        path: outboxFilePath(key, file.name),
        name: fileName(file.name, file.mimeType),
        mimeType: file.mimeType,
        size: file.size,
        content: content || undefined,
        title: title || undefined,
      },
    };
  }
  const text = content?.trim();
  if (!text) return null;
  // The server refuses a longer URL, and the text already holds it.
  return { ...base, body: { type: "text", content: text, title: title || undefined, url: url && url.length <= MAX_URL_CHARS ? url : undefined } };
}
