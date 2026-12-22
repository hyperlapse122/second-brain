import { describe, expect, it } from "vitest";
import { parseServerOrigin } from "./origin";

const release = { allowLocalHttp: false };
const dev = { allowLocalHttp: true };

describe("parseServerOrigin", () => {
  it("assumes https and keeps only the origin", () => {
    expect(parseServerOrigin(" brain.example.com/notes?x=1 ", release)).toEqual({ ok: true, origin: "https://brain.example.com" });
    expect(parseServerOrigin("localhost:8443", release)).toEqual({ ok: true, origin: "https://localhost:8443" });
  });

  it("allows plain http only to this machine, and only in a development build", () => {
    expect(parseServerOrigin("http://10.0.2.2:8787", dev)).toEqual({ ok: true, origin: "http://10.0.2.2:8787" });
    expect(parseServerOrigin("http://10.0.2.2:8787", release)).toEqual({ ok: false, reason: "insecure" });
    expect(parseServerOrigin("http://brain.example.com", dev)).toEqual({ ok: false, reason: "insecure" });
    expect(parseServerOrigin("http://localhost.example.com", dev)).toEqual({ ok: false, reason: "insecure" });
  });

  it("refuses what is not a server address", () => {
    expect(parseServerOrigin("  ", release)).toEqual({ ok: false, reason: "empty" });
    expect(parseServerOrigin("ftp://brain.example.com", release)).toEqual({ ok: false, reason: "invalid" });
    expect(parseServerOrigin("https://user:pw@brain.example.com", release)).toEqual({ ok: false, reason: "invalid" });
  });
});
