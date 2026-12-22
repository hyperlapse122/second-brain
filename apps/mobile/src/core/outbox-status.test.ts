import { describe, expect, it } from "vitest";
import type { OutboxItem } from "./outbox";
import { outboxStatus } from "./outbox-status";

const HOME = "https://home.example";
const item = (origin: string | null, state: OutboxItem["state"] = { kind: "queued" }): OutboxItem => ({
  key: "a",
  at: "2026-01-01T00:00:00.000Z",
  origin,
  workspace: null,
  source: "mobile",
  body: { type: "text", content: "a" },
  state,
  attempts: 0,
  refusals: 0,
  notBefore: 0,
});

describe("outboxStatus", () => {
  it("names the server an item waits for", () => {
    expect(outboxStatus(item("https://other.example:8445"), HOME)).toBe("other.example:8445에 로그인하면 보내요");
    expect(outboxStatus(item(HOME), null)).toBe("home.example에 로그인하면 보내요");
    expect(outboxStatus(item(HOME), HOME)).not.toContain("로그인");
    expect(outboxStatus(item(null), null)).toBe("로그인하면 보내요");
  });

  it("does not promise to send what waits for the owner", () => {
    expect(outboxStatus(item("https://other.example", { kind: "failed", message: "너무 커요", retryable: false, workspaceRefused: false }), HOME)).toBe("너무 커요");
  });
});
