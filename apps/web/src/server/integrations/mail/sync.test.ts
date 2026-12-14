import { describe, expect, it, vi } from "vitest";
import type { MailPresence, MailRef } from "../types.ts";
import { PROBE_PER_RUN, reconcileMail } from "./sync.ts";

const refs: MailRef[] = [
  { externalId: "<here@x>", locator: { id: "1" } },
  { externalId: "<gone@x>", locator: { id: "2" } },
  { externalId: "<unknown@x>", locator: null },
  { externalId: "<later@x>", locator: null },
];

/** A mirror whose recorded presences can be read back. */
const mirror = () => {
  const recorded = new Map<string, MailPresence["state"]>();
  return { recorded, stalest: vi.fn(async () => refs), recordPresence: vi.fn(async (id: string, p: MailPresence) => void recorded.set(id, p.state)) };
};

describe("reconcileMail", () => {
  it("records what the mailbox says about each mail and counts the gone ones", async () => {
    const answers: Record<string, MailPresence> = {
      "<here@x>": { state: "present", at: { locator: { id: "1b" }, url: null } },
      "<gone@x>": { state: "gone" },
      "<unknown@x>": { state: "unknown" },
      "<later@x>": { state: "unknown" },
    };
    const m = mirror();
    expect(await reconcileMail({ locate: async (ref) => answers[ref.externalId]! }, m, 5)).toBe(1);
    expect(m.stalest).toHaveBeenCalledWith(PROBE_PER_RUN, 5);
    expect(Object.fromEntries(m.recorded)).toEqual({ "<here@x>": "present", "<gone@x>": "gone", "<unknown@x>": "unknown", "<later@x>": "unknown" });
  });

  it("stops at a session that throws: that mail goes to the back of the queue and the rest wait for the next run", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const m = mirror();
    const locate = vi.fn(async (ref: MailRef): Promise<MailPresence> => {
      if (ref.externalId === "<gone@x>") throw new Error("IMAP server did not answer within 20s");
      return { state: "gone" };
    });
    expect(await reconcileMail({ locate }, m, 5)).toBe(1);
    expect(Object.fromEntries(m.recorded)).toEqual({ "<here@x>": "gone", "<gone@x>": "unknown" });
    expect(locate).toHaveBeenCalledTimes(2);
  });
});
