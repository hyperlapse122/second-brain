import { describe, expect, it } from "vitest";
import { detectMip } from "./mip-detect.ts";

const enc = new TextEncoder();
const utf16 = (s: string) => Uint8Array.from([...s].flatMap((c) => [c.charCodeAt(0), 0]));
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const bytes = (...parts: Array<Iterable<number>>) => Uint8Array.from(parts.flatMap((p) => [...p]));
const padding = (n: number) => new Uint8Array(n).fill(0x20);

describe("detectMip", () => {
  it("finds a protected mail by extension or content type", () => {
    expect(detectMip({ name: "message.rpmsg", bytes: new Uint8Array() })).toBe("mail");
    expect(detectMip({ name: "x.bin", contentType: "application/x-microsoft-rpmsg-message", bytes: new Uint8Array() })).toBe("mail");
  });

  it.each(["a.pfile", "scan.PPDF", "notes.ptxt", "photo.pjpg", "photo.ppng"])("finds the protected wrapper %s", (name) => {
    expect(detectMip({ name, bytes: new Uint8Array() })).toBe("file");
  });

  it.each(["a.pdf", "slides.ppt", "slides.pptx", "pic.png", "a.txt", "readme"])("does not mistake %s for a wrapper", (name) => {
    expect(detectMip({ name, bytes: enc.encode("plain") })).toBeNull();
  });

  it("finds an OLE Office file that holds an encrypted package or a DRM data space", () => {
    expect(detectMip({ name: "a.docx", bytes: bytes(OLE, padding(600), utf16("EncryptedPackage")) })).toBe("file");
    expect(detectMip({ name: "a.xls", bytes: bytes(OLE, padding(40), utf16("DRMEncryptedDataSpace")) })).toBe("file");
  });

  it("leaves a plain OLE file, a zip-based docx, and a wrong extension alone", () => {
    expect(detectMip({ name: "a.doc", bytes: bytes(OLE, padding(600), utf16("WordDocument")) })).toBeNull();
    expect(detectMip({ name: "a.docx", bytes: bytes(enc.encode("PK\u0003\u0004"), utf16("EncryptedPackage")) })).toBeNull();
    expect(detectMip({ name: "a.bin", bytes: bytes(OLE, utf16("EncryptedPackage")) })).toBeNull();
  });

  it("finds a PDF marked by IRM services within its first 64 KiB only", () => {
    const marker = enc.encode("/Filter /MicrosoftIRMServices");
    expect(detectMip({ name: "a.pdf", bytes: bytes(enc.encode("%PDF-1.7\n"), marker) })).toBe("file");
    expect(detectMip({ name: "x", contentType: "application/pdf", bytes: bytes(enc.encode("%PDF-1.7\n"), marker) })).toBe("file");
    expect(detectMip({ name: "a.pdf", bytes: bytes(enc.encode("%PDF-1.7\n"), padding(70_000), marker) })).toBeNull();
    expect(detectMip({ name: "a.pdf", bytes: enc.encode("%PDF-1.7\nhello") })).toBeNull();
  });
});
