import { describe, expect, it, vi } from "vitest";
import { itemProgress, MAX_ITEM_ATTEMPTS, SKIPPED } from "./progress.ts";

const position = { since: "2026-12-01T00:00:00Z", atSince: [] };

describe("itemProgress", () => {
  it("marks the item as started, durably, before its work runs", async () => {
    const saves: unknown[] = [];
    const save = vi.fn(async (c: Record<string, unknown>) => void saves.push(c));
    const work = vi.fn(async () => {
      expect(saves).toEqual([{ ...position, inflight: { id: "a", attempts: 1 } }]);
      return "done";
    });
    expect(await itemProgress({}, save).run(position, "a", work)).toBe("done");
    expect(work).toHaveBeenCalledOnce();
  });

  it("counts a run that died inside the item as an attempt", async () => {
    const save = vi.fn(async () => undefined);
    await itemProgress({ ...position, inflight: { id: "a", attempts: 1 } }, save).run(position, "a", async () => "ok");
    expect(save).toHaveBeenCalledWith({ ...position, inflight: { id: "a", attempts: 2 } });
  });

  it(`skips an item after ${MAX_ITEM_ATTEMPTS} runs died inside it`, async () => {
    const save = vi.fn(async () => undefined);
    const work = vi.fn(async () => "ok");
    const progress = itemProgress({ ...position, inflight: { id: "a", attempts: MAX_ITEM_ATTEMPTS } }, save);
    expect(await progress.run(position, "a", work)).toBe(SKIPPED);
    expect(work).not.toHaveBeenCalled();
    // The next item starts fresh.
    expect(await progress.run(position, "b", work)).toBe("ok");
    expect(save).toHaveBeenCalledWith({ ...position, inflight: { id: "b", attempts: 1 } });
  });

  it("clears the mark when the work throws, so a passing outage never costs a message", async () => {
    const save = vi.fn(async () => undefined);
    const progress = itemProgress({ ...position, inflight: { id: "a", attempts: 1 } }, save);
    await expect(progress.run(position, "a", async () => Promise.reject(new Error("Graph answered 429")))).rejects.toThrow("429");
    expect(save).toHaveBeenLastCalledWith(position);
  });
});
