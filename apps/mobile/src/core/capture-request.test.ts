import { describe, expect, it } from "vitest";
import { captureRequest } from "./capture-request";
import { outboxItemFromQueue } from "./share-queue";

const shared = { v: 1, key: "0b6c2a9e-3f1d-4c8a-9b21-5e7d0f4a6c33", at: "2026-12-22T01:02:03.004Z", source: "ios-share" };
const once = { key: shared.key, at: shared.at };

describe("captureRequest", () => {
  it("sends a file's name and the words shared with it", () => {
    const item = outboxItemFromQueue({ ...shared, workspace: "work", content: "내일까지", file: { name: "일정.pdf", mimeType: "application/pdf", size: 1 } })!;
    expect(captureRequest(item)).toMatchObject({ type: "file", meta: { name: "일정.pdf", content: "내일까지", workspace: "work", source: "ios-share", once } });
  });

  it("leaves the workspace to the server when none was chosen", () => {
    const { json } = captureRequest(outboxItemFromQueue({ ...shared, content: "글", url: "https://a.example" })!) as { json: object };
    expect(JSON.parse(JSON.stringify(json))).toEqual({ content: "글", url: "https://a.example", source: "ios-share", once });
  });
});
