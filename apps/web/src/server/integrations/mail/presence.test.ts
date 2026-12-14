import { describe, expect, it } from "vitest";
import { presenceChange } from "./presence.ts";

const here = { state: "present" as const, at: { locator: { id: "new" }, url: "https://mail/new" } };
const fresh = { goneAt: null, sourceDeprecated: false };

describe("presenceChange", () => {
  it("deprecates a canonical note once its mail is gone, and keeps the first stamp on a repeat", () => {
    const first = presenceChange(fresh, "canonical", { state: "gone" }, 10);
    expect(first).toEqual({ item: { checkedAt: 10, goneAt: 10, sourceDeprecated: true }, note: "deprecate", at: null });
    const again = presenceChange({ goneAt: 10, sourceDeprecated: true }, "deprecated", { state: "gone" }, 20);
    expect(again).toEqual({ item: { checkedAt: 20, goneAt: 10, sourceDeprecated: true }, note: null, at: null });
  });

  it("leaves a note the owner made canonical again after its mail went away", () => {
    expect(presenceChange({ goneAt: 10, sourceDeprecated: true }, "canonical", { state: "gone" }, 20).note).toBeNull();
  });

  it("restores only a note this mirror deprecated", () => {
    expect(presenceChange({ goneAt: 10, sourceDeprecated: true }, "deprecated", here, 20).note).toBe("restore");
    // The owner deprecated it before the mail went away: the mail coming back does not undo that.
    expect(presenceChange(fresh, "deprecated", { state: "gone" }, 10).item.sourceDeprecated).toBe(false);
    expect(presenceChange({ goneAt: 10, sourceDeprecated: false }, "deprecated", here, 20).note).toBeNull();
  });

  it("records the new place and link of a mail that is still there", () => {
    expect(presenceChange(fresh, "canonical", here, 5)).toEqual({ item: { checkedAt: 5, goneAt: null, sourceDeprecated: false, locator: { id: "new" } }, note: null, at: here.at });
  });

  it("only re-queues a mail it could not check, and never touches a note in the trash", () => {
    expect(presenceChange({ goneAt: 3, sourceDeprecated: true }, "deprecated", { state: "unknown" }, 5)).toEqual({ item: { checkedAt: 5 }, note: null, at: null });
    expect(presenceChange(fresh, null, { state: "gone" }, 5).note).toBeNull();
  });
});
