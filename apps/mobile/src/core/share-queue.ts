import { z } from "zod";
import { fileName } from "./file-name";
import type { OutboxItem } from "./outbox";

/**
 * One shared item as the native side wrote it: `share-queue/<key>/item.json`, with a shared file beside it as
 * `file`. The file's own name is only in here: a name such as `[공지] 일정.pdf` does not survive as a path on every
 * platform. The iOS extension (`ShareStore.swift`) and the Android share target (`ShareStore.kt`) write this shape.
 */
const queueItem = z.object({
  v: z.literal(1),
  key: z.uuid(),
  at: z.iso.datetime(),
  /** The server signed in to when it was shared. */
  origin: z.string().nullish(),
  workspace: z.string().nullish(),
  source: z.string().max(40),
  content: z.string().nullish(),
  title: z.string().nullish(),
  url: z.string().nullish(),
  file: z
    .object({
      name: z.string().min(1),
      mimeType: z.string(),
      size: z.number().int().nonnegative(),
    })
    .nullish(),
});

export const MAX_URL_CHARS = 2000;

/** Null when the record holds nothing that can be sent. */
export function outboxItemFromQueue(record: unknown): OutboxItem | null {
  const parsed = queueItem.safeParse(record);
  if (!parsed.success) return null;
  const { key, at, origin, workspace, source, content, title, url, file } = parsed.data;
  const base = { key, at, origin: origin || null, workspace: workspace || null, source, state: { kind: "queued" as const }, attempts: 0, refusals: 0, notBefore: 0 };
  if (file) {
    return {
      ...base,
      body: {
        type: "file",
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
