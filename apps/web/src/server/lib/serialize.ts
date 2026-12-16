/** Runs jobs for the same key one after another, so a check-then-write pair stays together within an isolate. */
export function serialize<T>(locks: Map<string, Promise<unknown>>, key: string, job: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const next = previous.catch(() => undefined).then(job);
  locks.set(key, next);
  return next.finally(() => {
    if (locks.get(key) === next) locks.delete(key);
  });
}
