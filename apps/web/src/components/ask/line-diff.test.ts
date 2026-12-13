import { describe, expect, it } from "vitest";
import { lineDiff } from "./line-diff";

describe("lineDiff", () => {
  it("shows a replaced line as removal then addition, folding distant unchanged lines", () => {
    const before = ["# VPN", "a", "b", "c", "회사 VPN은 OpenVPN을 쓴다", "d"].join("\n");
    const after = ["# VPN", "a", "b", "c", "회사 VPN은 WireGuard를 쓴다", "d"].join("\n");
    expect(lineDiff(before, after)).toEqual([
      { op: "skip", count: 3 },
      { op: "same", text: "c" },
      { op: "del", text: "회사 VPN은 OpenVPN을 쓴다" },
      { op: "add", text: "회사 VPN은 WireGuard를 쓴다" },
      { op: "same", text: "d" },
    ]);
  });

  it("reports no change for identical text", () => {
    expect(lineDiff("x\ny", "x\ny").every((r) => r.op === "same" || r.op === "skip")).toBe(true);
  });
});
