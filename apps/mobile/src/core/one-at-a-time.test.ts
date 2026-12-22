import { describe, expect, it } from "vitest";
import { oneAtATime } from "./one-at-a-time";

describe("oneAtATime", () => {
  it("runs once more for calls that came while it ran, so what arrived meanwhile is seen", async () => {
    const queue = ["a"];
    const taken: string[] = [];
    let calls = 0;
    const run = oneAtATime(async () => {
      calls += 1;
      // It has read the queue before the next item lands in it.
      const seen = queue.splice(0);
      await Promise.resolve();
      if (calls === 1) queue.push("b");
      taken.push(...seen);
    });
    const first = run();
    await Promise.all([first, run(), run()]);
    expect(taken).toEqual(["a", "b"]);
    expect(calls).toBe(2);
  });

  it("runs again after a run that failed", async () => {
    let calls = 0;
    const run = oneAtATime(async () => {
      calls += 1;
      if (calls === 1) throw new Error("disk");
    });
    await expect(run()).rejects.toThrow("disk");
    await expect(run()).resolves.toBeUndefined();
  });
});
