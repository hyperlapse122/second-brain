import { describe, expect, it } from "vitest";
import { invalid } from "../domain/errors.ts";
import { INTEGRATION_PROVIDERS } from "../../shared/enums.ts";
import { SETTINGS, settingsPatchShape, settingsWrites, splitConfig } from "./settings-table.ts";

const FOLDER = "1aBcDeFgHiJkLm";

describe("splitConfig", () => {
  it("shows each block only for the providers that have it", () => {
    const has = (provider: string) => Object.entries(splitConfig(provider, {}).views).filter(([, v]) => v !== null).map(([key]) => key);
    expect(has("imap")).toEqual(["mail"]);
    expect(has("m365")).toEqual(["mail", "chat"]);
    expect(has("google")).toEqual(["drive"]);
    expect(has("notion")).toEqual([]);
    expect(has("ical")).toEqual([]);
  });

  it("keeps the blocks' own keys out of the plain config", () => {
    const { plain } = splitConfig("m365", { label: "Work", tenantId: "t", mail: {}, chat: {}, sources: [] });
    expect(plain).toEqual({ label: "Work", tenantId: "t" });
  });

  it("reads defaults for an absent or broken block, and Drive sources from config.sources", () => {
    expect(splitConfig("imap", { mail: { triage: { threshold: "high" } } }).views.mail?.triage.mode).toBe("heuristic");
    expect(splitConfig("google", { label: "me" }).views.drive).toEqual({ sources: [{ kind: "shared" }] });
    expect(splitConfig("google", { sources: [{ kind: "folder", id: FOLDER }] }).views.drive).toEqual({ sources: [{ kind: "folder", id: FOLDER }] });
    expect(splitConfig("google", { sources: "garbage" }).views.drive).toEqual({ sources: [{ kind: "shared" }] });
  });
});

describe("settingsWrites", () => {
  it("writes nothing for an empty patch", () => {
    expect(settingsWrites("m365", {}, {}, invalid)).toEqual([]);
  });

  it("merges a mail patch into the stored policy and writes it at $.mail", () => {
    const config = { mail: { triage: { mode: "model", instructions: "keep Ann" }, attachments: false } };
    const [path, value] = settingsWrites("imap", config, { mail: { triage: { threshold: 0.8 } } }, invalid)[0]!;
    expect(path).toBe("$.mail");
    expect(value).toEqual({ triage: { mode: "model", model: "clef-flash", instructions: "keep Ann", threshold: 0.8 }, attachments: false });
  });

  it("writes a chat patch at $.chat and Drive selectors, whole, at $.sources", () => {
    const sources = [{ kind: "drive" as const, id: FOLDER }];
    expect(settingsWrites("m365", {}, { chat: { triage: { mode: "all" } } }, invalid)[0]?.[0]).toBe("$.chat");
    expect(settingsWrites("google", { sources: [{ kind: "shared" }] }, { drive: { sources } }, invalid)).toEqual([["$.sources", sources]]);
  });

  it("writes every block named, in table order", () => {
    const writes = settingsWrites("m365", {}, { chat: { triage: { mode: "all" } }, mail: { attachments: false } }, invalid);
    expect(writes.map(([path]) => path)).toEqual(["$.mail", "$.chat"]);
  });

  it.each([
    ["notion", { mail: { attachments: false } }, "notion has no mail policy"],
    ["imap", { chat: { triage: { mode: "all" as const } } }, "imap has no chat policy"],
    ["m365", { drive: { sources: [{ kind: "shared" as const }] } }, "m365 has no Drive sources"],
  ])("refuses a block %s does not have", (provider, patch, message) => {
    expect(() => settingsWrites(provider, {}, patch, invalid)).toThrow(message);
  });
});

describe("settingsPatchShape", () => {
  it("has one optional field per block, with each block's validation", () => {
    expect(Object.keys(settingsPatchShape)).toEqual(Object.keys(SETTINGS));
    expect(settingsPatchShape.mail.safeParse(undefined).success).toBe(true);
    expect(settingsPatchShape.mail.safeParse({ triage: { threshold: 2 } }).success).toBe(false);
    expect(settingsPatchShape.drive.safeParse({ sources: [] }).success).toBe(false);
    expect(settingsPatchShape.drive.safeParse({ sources: [{ kind: "folder", id: "bad" }] }).success).toBe(false);
  });
});

describe("providers", () => {
  it("each block applies to a known provider", () => {
    for (const block of Object.values(SETTINGS)) expect(INTEGRATION_PROVIDERS.some((p) => block.applies(p))).toBe(true);
  });
});
