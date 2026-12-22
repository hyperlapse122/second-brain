import { describe, expect, it } from "vitest";
import { outboxItemFromQueue } from "./share-queue";

const base = { v: 1, key: "0b6c2a9e-3f1d-4c8a-9b21-5e7d0f4a6c33", at: "2026-12-22T01:02:03.004Z", origin: "https://a.example", workspace: "personal", source: "ios-share" };

describe("outboxItemFromQueue", () => {
  it("turns a shared link into a queued text item with the same key and time", () => {
    expect(outboxItemFromQueue({ ...base, kind: "text", content: "제목\nhttps://a.example", title: "제목", url: "https://a.example" })).toEqual({
      key: base.key,
      at: base.at,
      origin: "https://a.example",
      workspace: "personal",
      source: "ios-share",
      state: { kind: "queued" },
      attempts: 0,
      refusals: 0,
      notBefore: 0,
      body: { type: "text", content: "제목\nhttps://a.example", title: "제목", url: "https://a.example" },
    });
  });

  it("keeps a shared file's name and the words shared with it", () => {
    const item = outboxItemFromQueue({ ...base, origin: null, workspace: null, content: "내일까지", file: { name: "[공지] 일정.pdf", mimeType: "application/pdf", size: 12 } });
    expect(item).toMatchObject({ origin: null, workspace: null });
    expect(item?.body).toMatchObject({ type: "file", name: "[공지] 일정.pdf", size: 12, content: "내일까지" });
  });

  it("drops a URL the server would refuse and names a file the server can route", () => {
    const url = `https://a.example/${"x".repeat(2000)}`;
    expect(outboxItemFromQueue({ ...base, content: url, url })?.body).toMatchObject({ type: "text", url: undefined });
    expect(outboxItemFromQueue({ ...base, file: { name: "scan", mimeType: "application/pdf", size: 1 } })?.body).toMatchObject({ name: "scan.pdf" });
  });

  it("takes a path in a name only as text", () => {
    expect(outboxItemFromQueue({ ...base, file: { name: "../x.txt", mimeType: "text/plain", size: 1 } })?.body).toMatchObject({ name: "_x.txt" });
  });

  it("refuses a record with nothing to send, or another version", () => {
    expect(outboxItemFromQueue({ ...base, content: "   " })).toBeNull();
    expect(outboxItemFromQueue({ ...base, v: 2, content: "x" })).toBeNull();
    expect(outboxItemFromQueue("junk")).toBeNull();
  });
});
