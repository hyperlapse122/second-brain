import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import { oneAtATime } from "../core/one-at-a-time";
import { importShareQueue, type ImportProblem } from "../core/share-import";
import { APP_GROUP } from "./config";
import { insert, outboxFile } from "./outbox";
import { createStore } from "./store";

const MINUTE = 60_000;

/** Where the share targets write. On Android `filesDir` is the app's document directory. */
const root = () => (Platform.OS === "ios" ? (Paths.appleSharedContainers[APP_GROUP] ?? null) : Paths.document);

const olderThan = (entry: Directory | File, ms: number) => {
  const modified = entry instanceof File ? entry.modificationTime : entry.info().modificationTime;
  return !!modified && Date.now() - modified > ms;
};

/** What was shared and is not in the outbox, as the last import left it. */
export const importProblems = createStore<ImportProblem[]>([]);

const entry = (name: string) => new Directory(root()!, "share-queue", name);

/** Moves shared items into the outbox. */
export const importShares = oneAtATime(async () => {
  const container = root();
  if (!container) return;
  const queue = new Directory(container, "share-queue");
  if (queue.exists) {
    importProblems.set(
      await importShareQueue({
        entries: () =>
          queue
            .list()
            .filter((found) => found instanceof Directory)
            .map((found) => ({ name: found.name, abandoned: olderThan(found, 10 * MINUTE) })),
        record: async (name) => JSON.parse(await new File(entry(name), "item.json").text()) as unknown,
        keepFile: (name, item) => new File(entry(name), "file").copy(outboxFile(item.key), { overwrite: true }),
        insert,
        remove: (name) => entry(name).delete(),
      }),
    );
  }
  try {
    // Request bodies the iOS extension wrote for its own background upload.
    const uploads = new Directory(container, "share-upload");
    if (uploads.exists) for (const body of uploads.list()) if (olderThan(body, 24 * 60 * MINUTE)) body.delete();
  } catch {
    // The next run clears them.
  }
});

/** Gives up on an item that cannot be imported. */
export function removeShare(name: string): void {
  const left = entry(name);
  // An import may have taken it in while the owner was deciding.
  if (left.exists) left.delete();
  importProblems.set(importProblems.get().filter((problem) => problem.name !== name));
}
