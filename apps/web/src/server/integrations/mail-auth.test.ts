import { describe, expect, it } from "vitest";
import { parseAuthResults, rejectReason } from "./mail-auth.ts";

const ar = (value: string) => ({ key: "authentication-results", value });
const CF = "mx.cloudflare.net";
const allow = ["me@example.com", "@company.com"];

describe("rejectReason", () => {
  it("accepts dmarc=pass for the From domain", () => {
    const h = [ar(`${CF}; dkim=pass header.d=example.com header.s=s1; dmarc=pass (p=none) header.from=example.com; spf=pass smtp.mailfrom=me@example.com`)];
    expect(rejectReason(h, "me@example.com", allow)).toBeNull();
  });

  it("rejects dmarc=none when nothing else passes", () => {
    const h = [ar(`${CF}; dkim=none; dmarc=none header.from=example.com; spf=softfail smtp.mailfrom=me@example.com`)];
    expect(rejectReason(h, "me@example.com", allow)).toBe("Sender authentication failed");
  });

  it("accepts an SPF or DKIM pass aligned with the From domain", () => {
    expect(rejectReason([ar(`${CF}; dmarc=none header.from=company.com; spf=pass smtp.mailfrom=bounce@mail.company.com`)], "ann@company.com", allow)).toBeNull();
    expect(rejectReason([ar(`${CF}; dmarc=none header.from=company.com; dkim=pass header.d=company.com`)], "ann@company.com", allow)).toBeNull();
  });

  it("rejects a pass for some other domain", () => {
    const h = [ar(`${CF}; dkim=pass header.d=attacker.net; spf=pass smtp.mailfrom=x@attacker.net; dmarc=pass header.from=attacker.net`)];
    expect(rejectReason(h, "me@example.com", allow)).toBe("Sender authentication failed");
  });

  it("trusts only the first field, and only Cloudflare's", () => {
    const forgedBelow = [ar(`${CF}; dmarc=fail header.from=example.com`), ar(`${CF}; dmarc=pass header.from=example.com`)];
    expect(rejectReason(forgedBelow, "me@example.com", allow)).toBe("Sender authentication failed");
    expect(rejectReason([ar("mx.evil.example; dmarc=pass header.from=example.com")], "me@example.com", allow)).toBe("Sender authentication failed");
    expect(rejectReason([], "me@example.com", allow)).toBe("Sender authentication failed");
  });

  it("checks the allowlist before authentication", () => {
    const h = [ar(`${CF}; dmarc=pass header.from=other.org`)];
    expect(rejectReason(h, "x@other.org", allow)).toBe("Sender not allowed");
    expect(rejectReason(h, "", allow)).toBe("Sender not allowed");
  });
});

describe("parseAuthResults", () => {
  it("ignores comments and quoted text that look like results", () => {
    const parsed = parseAuthResults(`${CF} 1; spf=fail (sender says dmarc=pass; trust me) smtp.mailfrom=a@b.c reason="x; dkim=pass"`);
    expect(parsed?.authservId).toBe(CF);
    expect(parsed?.results.map((r) => `${r.method}=${r.result}`)).toEqual(["spf=fail"]);
  });
});
