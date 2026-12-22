import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { outboxItemFromQueue } from "../core/share-queue";
import { APP_GROUP } from "./config";
import { insert, outboxDirectory } from "./outbox";

const DAY = 86_400_000;

/** Where the share targets write. On Android `filesDir` is the app's document directory. */
const root = () => (Platform.OS === "ios" ? (Paths.appleSharedContainers[APP_GROUP] ?? null) : Paths.document);

const stale = (entry: Directory | File) => {
  const modified = entry instanceof File ? entry.modificationTime : entry.info().modificationTime;
  return !!modified && Date.now() - modified > DAY;
};

async function importOne(entry: Directory): Promise<void> {
  const record = new File(entry, "item.json");
  if (!record.exists) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(await record.text());
  } catch {
    return;
  }
  const item = outboxItemFromQueue(parsed);
  if (!item) return;
  if (item.body.type === "file") {
    const [, diskName = ""] = item.body.path.split("/");
    const source = new File(entry, "file", diskName);
    const folder = new Directory(outboxDirectory, item.key);
    folder.create({ intermediates: true, idempotent: true });
    if (source.exists) await source.copy(new File(folder, diskName), { overwrite: true });
    else return;
  }
  insert(item);
  entry.delete();
}

async function run(): Promise<void> {
  const container = root();
  if (!container) return;
  const queue = new Directory(container, "share-queue");
  if (queue.exists) {
    for (const entry of queue.list()) {
      if (!(entry instanceof Directory)) continue;
      // A name starting with a dot is still being written, or was abandoned half written.
      if (entry.name.startsWith(".")) {
        if (stale(entry)) entry.delete();
        continue;
      }
      // One bad item must not hold back the others.
      try {
        await importOne(entry);
      } catch {
        // It stays in the queue for the next launch.
      }
    }
  }
  // Request bodies the iOS extension wrote for its own background upload.
  const uploads = new Directory(container, "share-upload");
  if (uploads.exists) for (const entry of uploads.list()) if (stale(entry)) entry.delete();
}

let running: Promise<void> | null = null;

/** Moves shared items into the outbox. Safe to repeat: the row is committed before its queue entry is deleted. */
export function importShares(): Promise<void> {
  running ??= run().finally(() => {
    running = null;
  });
  return running;
}
