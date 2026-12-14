import { describe, expect, it, vi } from "vitest";
import type { MailLocation, MailSource } from "../types.ts";
import { PROBE_PER_RUN, reconcileMail } from "./reconcile.ts";

const refs = [
  { externalId: "<here@x>", locator: { id: "1" } },
  { externalId: "<gone@x>", locator: { id: "2" } },
  { externalId: "<unknown@x>", locator: null },
];

const mirror = () => ({
  stalest: vi.fn(async () => refs),
  markPresent: vi.fn(async () => undefined),
  markGone: vi.fn(async () => undefined),
  markChecked: vi.fn(async () => undefined),
});

const source = (probe: MailSource["probe"]): MailSource => ({ read: vi.fn(), probe, close: vi.fn() });

describe("reconcileMail", () => {
  it("deprecates what the mailbox lost, moves what it kept, and only re-queues what it could not check", async () => {
    const at: MailLocation = { locator: { id: "1b" }, url: "https://outlook/1b" };
    const m = mirror();
    const gone = await reconcileMail(source(async () => new Map([["<here@x>", at], ["<gone@x>", null]])), m, 5);
    expect(gone).toBe(1);
    expect(m.stalest).toHaveBeenCalledWith(PROBE_PER_RUN);
    expect(m.markPresent).toHaveBeenCalledWith("<here@x>", at, 5);
    expect(m.markGone).toHaveBeenCalledWith("<gone@x>", 5);
    expect(m.markChecked).toHaveBeenCalledWith("<unknown@x>", 5);
  });

  it("never fails the sync when the mailbox check fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const m = mirror();
    expect(await reconcileMail(source(() => Promise.reject(new Error("socket closed"))), m, 5)).toBe(0);
    expect(m.markGone).not.toHaveBeenCalled();
  });
});
