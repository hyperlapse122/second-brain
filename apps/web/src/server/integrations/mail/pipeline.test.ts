import type { Attachment, Email } from "postal-mime";
import { describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, routeAttachment } from "./attachments.ts";
import { MipError, type MipService } from "./mip.ts";
import { captureMail, type MailAi, type MailContext } from "./pipeline.ts";
import { mailPolicySchema } from "./policy.ts";

const enc = new TextEncoder();
const buf = (text: string) => enc.encode(text).buffer as ArrayBuffer;

const attachment = (filename: string, text = "data", mimeType = "application/octet-stream"): Attachment => ({ filename, mimeType, disposition: "attachment", content: buf(text) });
const email = (over: Partial<Email> = {}): Email => ({
  headers: [],
  headerLines: [],
  from: { name: "Ann", address: "ann@example.com" },
  to: [{ name: "", address: "me@example.com" }],
  subject: "Q3 plan",
  date: "2026-12-01T00:00:00.000Z",
  text: "Hello",
  attachments: [],
  ...over,
});

const converter = (): MailAi => ({
  run: vi.fn().mockResolvedValue({ answers: { keep: { type: "noul", noul: 0.9 }, category: { choice: "document" } } }),
  toMarkdown: vi.fn(async (files: Array<{ name: string }>) => files.map((f) => ({ name: f.name, format: "markdown", data: `markdown of ${f.name}` }))),
});
const mip = (over: Partial<MipService> = {}): MipService => ({
  decrypt: vi.fn(async (name, data) => ({ protected: true, name: name.replace(/\.pfile$/, ".txt"), data })),
  inspectRpmsg: vi.fn(),
  ...over,
});
const ctx = (over: Partial<MailContext> = {}): MailContext => ({ policy: mailPolicySchema.parse({}), ai: converter(), mip: async () => null, ...over });

describe("captureMail", () => {
  it("keeps person-to-person mail with the plain tag and skips automated mail in heuristic mode", async () => {
    const kept = await captureMail(email(), ctx());
    expect(kept).toMatchObject({ title: "Q3 plan", tags: ["email"], sentAt: Date.parse("2026-12-01T00:00:00.000Z") });
    expect(kept?.content).toBe("From: Ann <ann@example.com>\nTo: me@example.com\nDate: 2026-12-01T00:00:00.000Z\n\nHello");
    expect(await captureMail(email({ from: { name: "", address: "no-reply@example.com" } }), ctx())).toBeNull();
  });

  it("lets the model decide and tags the category in model mode", async () => {
    const ai = converter();
    const policy = mailPolicySchema.parse({ triage: { mode: "model" } });
    const kept = await captureMail(email({ from: { name: "", address: "no-reply@example.com" } }), ctx({ ai, policy }));
    expect(kept?.tags).toEqual(["email", "mail:document"]);
    vi.mocked(ai.run).mockResolvedValue({ answers: { keep: { type: "noul", noul: 0.1 }, category: { choice: "newsletter" } } });
    expect(await captureMail(email(), ctx({ ai, policy }))).toBeNull();
  });

  it("reads attachments into the note, and skips formats it cannot read", async () => {
    const ai = converter();
    const kept = await captureMail(email({ attachments: [attachment("report.pdf"), attachment("notes.txt", "plain words"), attachment("big.zip")] }), ctx({ ai }));
    expect(kept?.content).toContain("## 첨부\n### report.pdf\nmarkdown of report.pdf");
    expect(kept?.content).toContain("### notes.txt\nplain words");
    expect(kept?.content).toContain("### big.zip — 건너뜀 (지원하지 않는 형식)");
    expect(vi.mocked(ai.toMarkdown)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(ai.toMarkdown).mock.calls[0]![0].map((f) => f.name)).toEqual(["report.pdf"]);
  });

  it("does not read attachments when the policy turns them off, but still lists them", async () => {
    const ai = converter();
    const policy = mailPolicySchema.parse({ attachments: false });
    const kept = await captureMail(email({ attachments: [attachment("report.pdf")] }), ctx({ ai, policy }));
    expect(kept?.content).toContain("### report.pdf — 건너뜀 (첨부 읽기 꺼짐)");
    expect(ai.toMarkdown).not.toHaveBeenCalled();
  });

  it("ignores images embedded in the body and caps how many attachments it reads", async () => {
    const logo: Attachment = { ...attachment("logo.png"), disposition: "inline", related: true, mimeType: "image/png" };
    const many = Array.from({ length: MAX_ATTACHMENTS + 2 }, (_, i) => attachment(`f${i}.txt`));
    const kept = await captureMail(email({ attachments: [logo, ...many] }), ctx());
    expect(kept?.content).not.toContain("logo.png");
    expect(kept?.content).toContain(`### f${MAX_ATTACHMENTS}.txt — 건너뜀 (첨부가 너무 많음)`);
  });

  it("keeps the mail when conversion fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ai = converter();
    vi.mocked(ai.toMarkdown).mockRejectedValue(new Error("boom"));
    const kept = await captureMail(email({ attachments: [attachment("report.pdf")] }), ctx({ ai }));
    expect(kept?.content).toContain("### report.pdf — 건너뜀 (변환 실패)");
  });

  it("decrypts a protected attachment when the workspace has a MIP sign-in, and says so when it has none", async () => {
    const protectedFile = attachment("secret.pfile", "classified");
    const withMip = await captureMail(email({ attachments: [protectedFile] }), ctx({ mip: async () => mip() }));
    expect(withMip?.content).toContain("### secret.txt (MIP 보호 → 복호화됨)\nclassified");
    const without = await captureMail(email({ attachments: [protectedFile] }), ctx());
    expect(without?.content).toContain("### secret.pfile — 보호됨 (복호화 불가)");
  });

  it("marks an attachment undecryptable when the container refuses, and reads a not-protected one as it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const denied = mip({ decrypt: vi.fn().mockRejectedValue(new MipError("access_denied", "no rights")) });
    expect((await captureMail(email({ attachments: [attachment("a.pfile")] }), ctx({ mip: async () => denied })))?.content).toContain("### a.pfile — 보호됨 (복호화 불가)");
    const plain = mip({ decrypt: vi.fn().mockRejectedValue(new MipError("not_protected", "plain")) });
    expect((await captureMail(email({ attachments: [attachment("b.txt", "words", "text/plain")] }), ctx({ mip: async () => plain })))?.content).toContain("### b.txt\nwords");
  });

  it("takes the body and attachments of a protected mail from the container, before triage", async () => {
    const service = mip({
      inspectRpmsg: vi.fn(async () => ({ bodyType: "html" as const, body: enc.encode("<p>Secret <b>plan</b></p>"), attachments: [{ name: "inner.txt", data: enc.encode("inner text") }] })),
    });
    const ai = converter();
    const policy = mailPolicySchema.parse({ triage: { mode: "model" } });
    const kept = await captureMail(email({ text: "This message is protected.", attachments: [attachment("message.rpmsg")] }), ctx({ ai, policy, mip: async () => service }));
    expect(kept?.content).toContain("(MIP 보호 메일 → 복호화됨)");
    expect(kept?.content).toContain("Secret plan");
    expect(kept?.content).not.toContain("This message is protected.");
    expect(kept?.content).toContain("### inner.txt\ninner text");
    expect((vi.mocked(ai.run).mock.calls[0]![1] as { state: { body: string } }).state.body).toBe("Secret plan");
  });

  it("notes a protected mail it cannot open and keeps the envelope body", async () => {
    const kept = await captureMail(email({ text: "This message is protected.", attachments: [attachment("message.rpmsg")] }), ctx());
    expect(kept?.content).toContain("This message is protected.");
    expect(kept?.content).toContain("### message.rpmsg — 보호됨 (복호화 불가)");
  });

  it("does not send a protected mail over the attachment cap to the container", async () => {
    const service = mip();
    const big: Attachment = { filename: "message.rpmsg", mimeType: "application/octet-stream", disposition: "attachment", content: new ArrayBuffer(MAX_ATTACHMENT_BYTES + 1) };
    const kept = await captureMail(email({ text: "This message is protected.", attachments: [big] }), ctx({ mip: async () => service }));
    expect(service.inspectRpmsg).not.toHaveBeenCalled();
    expect(kept?.content).toContain("### message.rpmsg — 건너뜀 (파일이 너무 큼)");
  });
});

describe("routeAttachment", () => {
  it.each([
    ["a.PDF", "application/octet-stream", "convert"],
    ["a.docx", "", "convert"],
    ["a.pptx", "", "none"],
    ["a.txt", "", "text"],
    ["invite", "text/calendar", "text"],
    ["a.zip", "application/zip", "none"],
  ])("routes %s (%s) to %s", (name, mime, via) => {
    expect(routeAttachment(name, mime).via).toBe(via);
  });
});
