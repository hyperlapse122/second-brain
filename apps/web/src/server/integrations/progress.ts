/** A message whose work started this many times and never finished is skipped on the next run. */
export const MAX_ITEM_ATTEMPTS = 2;

export const SKIPPED = Symbol("skipped");

interface Inflight {
  id: string;
  attempts: number;
}

const readInflight = (raw: unknown): Inflight | null => {
  const r = raw as Partial<Inflight> | null | undefined;
  return r && typeof r.id === "string" && typeof r.attempts === "number" ? { id: r.id, attempts: r.attempts } : null;
};

/**
 * Durable progress through one sync's items. Before the heavy work on an item, `run` saves the position reached so
 * far plus the item's id and attempt count. A thrown error clears that mark again, because a thrown error is not the
 * item's fault. Only a run that dies inside the work (out of memory, out of CPU) leaves the mark, so the next run
 * starts at that item and counts one more attempt; past MAX_ITEM_ATTEMPTS it skips the item instead of dying again.
 */
export function itemProgress(saved: Record<string, unknown>, save: (cursor: Record<string, unknown>) => Promise<void>) {
  const prior = readInflight(saved.inflight);
  return {
    async run<T>(position: Record<string, unknown>, id: string, work: () => Promise<T>): Promise<T | typeof SKIPPED> {
      const attempts = prior?.id === id ? prior.attempts + 1 : 1;
      if (attempts > MAX_ITEM_ATTEMPTS) {
        console.error("integration sync skipped an item that never finished", id, `${attempts - 1} attempts`);
        return SKIPPED;
      }
      await save({ ...position, inflight: { id, attempts } });
      try {
        return await work();
      } catch (error) {
        await save(position).catch(() => undefined);
        throw error;
      }
    },
  };
}
