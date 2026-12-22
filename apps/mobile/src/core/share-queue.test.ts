import { describe, expect, it } from "vitest";
import { outboxItemFromQueue } from "./share-queue";

const base = { v: 1, key: "0b6c2a9e-3f1d-4c8a-9b21-5e7d0f4a6c33", at: "2026-12-22T01:02:03.004Z", workspace: "personal", source: "ios-share" };

describe("outboxItemFromQueue", () => {
  it("turns a shared link into a queued text item with the same key and time", () => {
    expect(outboxItemFromQueue({ ...base, kind: "text", content: "제목\nhttps://a.example", title: "제목", url: "https://a.example" })).toEqual({
      key: base.key,
      at: base.at,
      workspace: "personal",
      source: "ios-share",
      state: { kind: "queued" },
      attempts: 0,
      refusals: 0,
      body: { type: "text", content: "제목\nhttps://a.example", title: "제목", url: "https://a.example" },
    });
  });

  it("points a file item at its place in the outbox", () => {
    const item = outboxItemFromQueue({ ...base, workspace: null, kind: "file", file: { name: "회의 자료.pdf", mimeType: "application/pdf", size: 12 } });
    expect(item?.workspace).toBeNull();
    expect(item?.body).toMatchObject({ type: "file", path: `${base.key}/회의 자료.pdf`, size: 12 });
  });

  it("drops a URL the server would refuse and names a file the server can route", () => {
    const url = `https://a.example/${"x".repeat(2000)}`;
    expect(outboxItemFromQueue({ ...base, content: url, url })?.body).toMatchObject({ type: "text", url: undefined });
    expect(outboxItemFromQueue({ ...base, file: { name: "scan", mimeType: "application/pdf", size: 1 } })?.body).toMatchObject({ name: "scan.pdf", path: `${base.key}/scan` });
  });

  it("refuses a record with nothing to send, a path for a name, or another version", () => {
    expect(outboxItemFromQueue({ ...base, content: "   " })).toBeNull();
    expect(outboxItemFromQueue({ ...base, file: { name: "../x", mimeType: "a/b", size: 1 } })).toBeNull();
    expect(outboxItemFromQueue({ ...base, v: 2, content: "x" })).toBeNull();
    expect(outboxItemFromQueue("junk")).toBeNull();
  });
});
