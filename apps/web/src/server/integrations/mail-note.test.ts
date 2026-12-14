import type { Email } from "postal-mime";
import { describe, expect, it } from "vitest";
import { mailToNote } from "./mail-note.ts";

const base: Email = { headers: [], headerLines: [], attachments: [] };

describe("mailToNote (inbound email)", () => {
  it("builds the header block and body the inbound handler has always stored", () => {
    const note = mailToNote({ ...base, from: { name: "Ann", address: "Ann@Example.com" }, to: [{ name: "", address: "me@example.com" }], subject: " Hi ", date: "2026-12-01T00:00:00.000Z", messageId: " <a@b> ", text: "Body" });
    expect(note).toEqual({
      messageId: "<a@b>",
      title: "Hi",
      content: "From: Ann <Ann@Example.com>\nTo: me@example.com\nDate: 2026-12-01T00:00:00.000Z\n\nBody",
      sentAt: Date.parse("2026-12-01T00:00:00.000Z"),
      from: "ann@example.com",
      automated: false,
    });
  });

  it("falls back to HTML text, a placeholder title, and header-only content", () => {
    expect(mailToNote({ ...base, html: "<p>Hi</p>" }).content).toBe("From: \n\nHi");
    expect(mailToNote(base)).toMatchObject({ title: "(no subject)", content: "From: ", sentAt: null, messageId: null });
  });
});
