import type { Attachment, Email } from "postal-mime";
import { describe, expect, it, vi } from "vitest";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS, routeAttachment } from "./attachments.ts";
import { MipError, type MipService } from "./mip.ts";
import { captureMail, renderOriginal, type MailAi, type MailContext } from "./pipeline.ts";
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

const link = { id: "<q3@example.com>", url: "https://outlook.example/q3" };
const capture = (mail: Email, c: MailContext) => captureMail(mail, c, link);

describe("captureMail note", () => {
  it("stores a summary of the whole mail, where the original lives, and the attachment names instead of the mail", async () => {
    const summarize = vi.fn(async () => "- Ann asks for the Q3 numbers by Friday");
    const kept = await capture(email({ text: "Hello ".repeat(5000), attachments: [attachment("notes.txt", "plain words")] }), ctx({ summarize }));
    expect(kept?.content).toBe(
      [
        "From: Ann <ann@example.com>\nTo: me@example.com\nDate: 2026-12-01T00:00:00.000Z\n메일 ID: <q3@example.com>\n원본: https://outlook.example/q3",
        "## 요약\n- Ann asks for the Q3 numbers by Friday",
        "## 첨부\n- notes.txt",
      ].join("\n\n"),
    );
    expect(summarize).toHaveBeenCalledWith(expect.objectContaining({ subject: "Q3 plan", original: kept?.original }));
    expect(kept?.original).toContain("### notes.txt\nplain words");
  });

  it("keeps the start of the body when there is no summarizer or it fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const long = `${"word ".repeat(400)}tail`;
    for (const summarize of [undefined, vi.fn().mockRejectedValue(new Error("down")), vi.fn(async () => "  ")]) {
      const kept = await capture(email({ text: long }), ctx({ summarize }));
      expect(kept?.content).toContain(`## 요약\n${"word ".repeat(160).trim()}…`);
      expect(kept?.content).not.toContain("tail");
    }
  });

  it("renders the same original again without triage, for a mail triage would drop", async () => {
    const automated = email({ from: { name: "", address: "no-reply@example.com" }, attachments: [attachment("notes.txt", "plain words")] });
    expect(await capture(automated, ctx())).toBeNull();
    const kept = await capture(email({ attachments: [attachment("notes.txt", "plain words")] }), ctx());
    expect(await renderOriginal(email({ attachments: [attachment("notes.txt", "plain words")] }), ctx())).toBe(kept?.original);
    expect(await renderOriginal(automated, ctx())).toContain("plain words");
  });
});

describe("captureMail", () => {
  it("keeps person-to-person mail with the plain tag and skips automated mail in heuristic mode", async () => {
    const kept = await capture(email(), ctx());
    expect(kept).toMatchObject({ title: "Q3 plan", tags: ["email"], sentAt: Date.parse("2026-12-01T00:00:00.000Z") });
    expect(kept?.original).toBe("From: Ann <ann@example.com>\nTo: me@example.com\nDate: 2026-12-01T00:00:00.000Z\n\nHello");
    expect(await capture(email({ from: { name: "", address: "no-reply@example.com" } }), ctx())).toBeNull();
  });

  it("lets the model decide and tags the category in model mode", async () => {
    const ai = converter();
    const policy = mailPolicySchema.parse({ triage: { mode: "model" } });
    const kept = await capture(email({ from: { name: "", address: "no-reply@example.com" } }), ctx({ ai, policy }));
    expect(kept?.tags).toEqual(["email", "mail:document"]);
    vi.mocked(ai.run).mockResolvedValue({ answers: { keep: { type: "noul", noul: 0.1 }, category: { choice: "newsletter" } } });
    expect(await capture(email(), ctx({ ai, policy }))).toBeNull();
  });

  it("reads attachments into the note, and skips formats it cannot read", async () => {
    const ai = converter();
    const kept = await capture(email({ attachments: [attachment("report.pdf"), attachment("notes.txt", "plain words"), attachment("big.zip")] }), ctx({ ai }));
    expect(kept?.original).toContain("## 첨부\n### report.pdf\nmarkdown of report.pdf");
    expect(kept?.original).toContain("### notes.txt\nplain words");
    expect(kept?.original).toContain("### big.zip — 건너뜀 (지원하지 않는 형식)");
    expect(vi.mocked(ai.toMarkdown)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(ai.toMarkdown).mock.calls[0]![0].map((f) => f.name)).toEqual(["report.pdf"]);
  });

  it("does not read attachments when the policy turns them off, but still lists them", async () => {
    const ai = converter();
    const policy = mailPolicySchema.parse({ attachments: false });
    const kept = await capture(email({ attachments: [attachment("report.pdf")] }), ctx({ ai, policy }));
    expect(kept?.original).toContain("### report.pdf — 건너뜀 (첨부 읽기 꺼짐)");
    expect(ai.toMarkdown).not.toHaveBeenCalled();
  });

  it("ignores images embedded in the body and caps how many attachments it reads", async () => {
    const logo: Attachment = { ...attachment("logo.png"), disposition: "inline", related: true, mimeType: "image/png" };
    const many = Array.from({ length: MAX_ATTACHMENTS + 2 }, (_, i) => attachment(`f${i}.txt`));
    const kept = await capture(email({ attachments: [logo, ...many] }), ctx());
    expect(kept?.original).not.toContain("logo.png");
    expect(kept?.original).toContain(`### f${MAX_ATTACHMENTS}.txt — 건너뜀 (첨부가 너무 많음)`);
  });

  it("keeps the mail when conversion fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const ai = converter();
    vi.mocked(ai.toMarkdown).mockRejectedValue(new Error("boom"));
    const kept = await capture(email({ attachments: [attachment("report.pdf")] }), ctx({ ai }));
    expect(kept?.original).toContain("### report.pdf — 건너뜀 (변환 실패)");
  });

  it("decrypts a protected attachment when the workspace has a MIP sign-in, and says so when it has none", async () => {
    const protectedFile = attachment("secret.pfile", "classified");
    const withMip = await capture(email({ attachments: [protectedFile] }), ctx({ mip: async () => mip() }));
    expect(withMip?.original).toContain("### secret.txt (MIP 보호 → 복호화됨)\nclassified");
    const without = await capture(email({ attachments: [protectedFile] }), ctx());
    expect(without?.original).toContain("### secret.pfile — 보호됨 (복호화 불가)");
  });

  it("marks an attachment undecryptable when the container refuses, and reads a not-protected one as it is", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const denied = mip({ decrypt: vi.fn().mockRejectedValue(new MipError("access_denied", "no rights")) });
    expect((await capture(email({ attachments: [attachment("a.pfile")] }), ctx({ mip: async () => denied })))?.original).toContain("### a.pfile — 보호됨 (복호화 불가)");
    const plain = mip({ decrypt: vi.fn().mockRejectedValue(new MipError("not_protected", "plain")) });
    expect((await capture(email({ attachments: [attachment("b.txt", "words", "text/plain")] }), ctx({ mip: async () => plain })))?.original).toContain("### b.txt\nwords");
  });

  it("takes the body and attachments of a protected mail from the container, before triage", async () => {
    const service = mip({
      inspectRpmsg: vi.fn(async () => ({ bodyType: "html" as const, body: enc.encode("<p>Secret <b>plan</b></p>"), attachments: [{ name: "inner.txt", data: enc.encode("inner text") }] })),
    });
    const ai = converter();
    const policy = mailPolicySchema.parse({ triage: { mode: "model" } });
    const kept = await capture(email({ text: "This message is protected.", attachments: [attachment("message.rpmsg")] }), ctx({ ai, policy, mip: async () => service }));
    expect(kept?.original).toContain("(MIP 보호 메일 → 복호화됨)");
    expect(kept?.original).toContain("Secret plan");
    expect(kept?.original).not.toContain("This message is protected.");
    expect(kept?.original).toContain("### inner.txt\ninner text");
    expect((vi.mocked(ai.run).mock.calls[0]![1] as { state: { body: string } }).state.body).toBe("Secret plan");
  });

  it("notes a protected mail it cannot open and keeps the envelope body", async () => {
    const kept = await capture(email({ text: "This message is protected.", attachments: [attachment("message.rpmsg")] }), ctx());
    expect(kept?.original).toContain("This message is protected.");
    expect(kept?.original).toContain("### message.rpmsg — 보호됨 (복호화 불가)");
  });

  it("does not send a protected mail over the attachment cap to the container", async () => {
    const service = mip();
    const big: Attachment = { filename: "message.rpmsg", mimeType: "application/octet-stream", disposition: "attachment", content: new ArrayBuffer(MAX_ATTACHMENT_BYTES + 1) };
    const kept = await capture(email({ text: "This message is protected.", attachments: [big] }), ctx({ mip: async () => service }));
    expect(service.inspectRpmsg).not.toHaveBeenCalled();
    expect(kept?.original).toContain("### message.rpmsg — 건너뜀 (파일이 너무 큼)");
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
