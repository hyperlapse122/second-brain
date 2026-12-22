import type { OutboxItem } from "./outbox";
import { outboxItemFromQueue } from "./share-queue";

/** The folder the share targets write to, and the outbox its items go to. */
export interface ShareQueue {
  /** `abandoned` is true when nothing touched the entry for so long that nobody is writing it any more. */
  entries(): { name: string; abandoned: boolean }[];
  /** The parsed `item.json` of an entry. */
  record(name: string): Promise<unknown>;
  keepFile(name: string, item: OutboxItem): Promise<void>;
  /** Commits the item to the outbox. The same key again changes nothing. */
  insert(item: OutboxItem): void;
  remove(name: string): void;
}

/** A shared item that is not in the outbox. It stays in the queue and is tried again until the owner deletes it. */
export interface ImportProblem {
  name: string;
  message: string;
}

const attempt = async (work: () => unknown): Promise<boolean> => {
  try {
    await work();
    return true;
  } catch {
    return false;
  }
};

/** Moves shared items into the outbox and returns those it could not. Safe to repeat wherever an earlier run stopped. */
export async function importShareQueue(queue: ShareQueue): Promise<ImportProblem[]> {
  const problems: ImportProblem[] = [];
  for (const { name, abandoned } of queue.entries()) {
    // A name starting with a dot is still being written, or was abandoned half written.
    if (name.startsWith(".")) {
      if (abandoned) await attempt(() => queue.remove(name));
      continue;
    }
    const item = await queue.record(name).then(outboxItemFromQueue, () => null);
    if (!item) {
      problems.push({ name, message: "공유한 내용을 읽지 못했어요." });
      continue;
    }
    const kept = await attempt(async () => {
      if (item.body.type === "file") await queue.keepFile(name, item);
      queue.insert(item);
    });
    // The row is committed, so an entry left behind only comes in once more under the same key.
    if (kept) await attempt(() => queue.remove(name));
    else problems.push({ name, message: "공유한 내용을 옮기지 못했어요. 저장 공간이 모자랄 수 있어요. 앱을 열 때마다 다시 시도해요." });
  }
  return problems;
}
