import { describe, expect, it } from "vitest";
import { parseAuthResults, routeMail } from "./mail-auth.ts";

const ar = (value: string) => ({ key: "authentication-results", value });
const CF = "mx.cloudflare.net";
const allow = ["me@example.com", "@company.com"];
const rejectionOf = (headers: { key: string; value: string }[], from: string, list: string[]) => {
  const decision = routeMail(headers, from, [{ allow: list }]);
  return "reject" in decision ? decision.reject : null;
};

describe("routeMail authentication", () => {
  it("accepts dmarc=pass for the From domain", () => {
    const h = [ar(`${CF}; dkim=pass header.d=example.com header.s=s1; dmarc=pass (p=none) header.from=example.com; spf=pass smtp.mailfrom=me@example.com`)];
    expect(rejectionOf(h, "me@example.com", allow)).toBeNull();
  });

  it("rejects dmarc=none when nothing else passes", () => {
    const h = [ar(`${CF}; dkim=none; dmarc=none header.from=example.com; spf=softfail smtp.mailfrom=me@example.com`)];
    expect(rejectionOf(h, "me@example.com", allow)).toBe("Sender authentication failed");
  });

  it("accepts an SPF or DKIM pass aligned with the From domain", () => {
    expect(rejectionOf([ar(`${CF}; dmarc=none header.from=company.com; spf=pass smtp.mailfrom=bounce@mail.company.com`)], "ann@company.com", allow)).toBeNull();
    expect(rejectionOf([ar(`${CF}; dmarc=none header.from=company.com; dkim=pass header.d=company.com`)], "ann@company.com", allow)).toBeNull();
  });

  it("rejects a pass for some other domain", () => {
    const h = [ar(`${CF}; dkim=pass header.d=attacker.net; spf=pass smtp.mailfrom=x@attacker.net; dmarc=pass header.from=attacker.net`)];
    expect(rejectionOf(h, "me@example.com", allow)).toBe("Sender authentication failed");
  });

  it("trusts only the first field, and only Cloudflare's", () => {
    const forgedBelow = [ar(`${CF}; dmarc=fail header.from=example.com`), ar(`${CF}; dmarc=pass header.from=example.com`)];
    expect(rejectionOf(forgedBelow, "me@example.com", allow)).toBe("Sender authentication failed");
    expect(rejectionOf([ar("mx.evil.example; dmarc=pass header.from=example.com")], "me@example.com", allow)).toBe("Sender authentication failed");
    expect(rejectionOf([], "me@example.com", allow)).toBe("Sender authentication failed");
  });

  it("checks the allowlist before authentication", () => {
    const h = [ar(`${CF}; dmarc=pass header.from=other.org`)];
    expect(rejectionOf(h, "x@other.org", allow)).toBe("Sender not allowed");
    expect(rejectionOf(h, "", allow)).toBe("Sender not allowed");
  });
});

describe("routeMail routing", () => {
  const pass = (domain: string) => [ar(`${CF}; dmarc=pass header.from=${domain}`)];
  const personal = { workspaceId: "ws_personal", allow: ["iam@h82.dev"] };
  const work = { workspaceId: "ws_work", allow: ["@company.com"] };
  const boss = { workspaceId: "ws_boss", allow: ["ceo@company.com"] };

  it("sends each sender to the workspace that lists it", () => {
    expect(routeMail(pass("h82.dev"), "iam@h82.dev", [personal, work])).toEqual({ route: personal });
    expect(routeMail(pass("company.com"), "Ann@Company.com", [personal, work])).toEqual({ route: work });
  });

  it("prefers an exact address over a domain, whatever the order", () => {
    expect(routeMail(pass("company.com"), "ceo@company.com", [work, boss])).toEqual({ route: boss });
    expect(routeMail(pass("company.com"), "ann@company.com", [work, boss])).toEqual({ route: work });
  });

  it("does not let a domain entry match a subdomain or a lookalike", () => {
    expect(routeMail(pass("mail.company.com"), "x@mail.company.com", [work])).toEqual({ reject: "Sender not allowed" });
    expect(routeMail(pass("notcompany.com"), "x@notcompany.com", [work])).toEqual({ reject: "Sender not allowed" });
  });
});

describe("routeMail archived workspaces", () => {
  const pass = [ar(`${CF}; dmarc=pass header.from=corp.com`)];
  const archived = { workspaceId: "ws_old", allow: ["ceo@corp.com"], archived: true };
  const active = { workspaceId: "ws_work", allow: ["@corp.com"], archived: false };

  it("refuses a sender an archived workspace lists, instead of falling through to a domain entry", () => {
    expect(routeMail(pass, "ceo@corp.com", [active, archived])).toEqual({ reject: "Sender not allowed" });
  });

  it("still routes the rest of the domain to the active workspace", () => {
    expect(routeMail(pass, "ann@corp.com", [active, archived])).toEqual({ route: active });
  });
});

describe("parseAuthResults", () => {
  it("ignores comments and quoted text that look like results", () => {
    const parsed = parseAuthResults(`${CF} 1; spf=fail (sender says dmarc=pass; trust me) smtp.mailfrom=a@b.c reason="x; dkim=pass"`);
    expect(parsed?.authservId).toBe(CF);
    expect(parsed?.results.map((r) => `${r.method}=${r.result}`)).toEqual(["spf=fail"]);
  });
});
