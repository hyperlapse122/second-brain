import { describe, expect, it } from "vitest";
import { signedOAuthQuery } from "./auth-client";

describe("signedOAuthQuery", () => {
  it("keeps only the parameters better-auth signed", () => {
    const search = "?client_id=c1&scope=memory%3Aread&next=%2Fnotes&ba_param=client_id&ba_param=scope&ba_param=ba_param&sig=abc";
    const signed = new URLSearchParams(signedOAuthQuery(search));
    expect(signed.get("client_id")).toBe("c1");
    expect(signed.get("scope")).toBe("memory:read");
    expect(signed.get("sig")).toBe("abc");
    expect(signed.has("next")).toBe(false);
  });

  it("is undefined for a page not reached through OAuth", () => {
    expect(signedOAuthQuery("?next=%2F")).toBeUndefined();
    expect(signedOAuthQuery("?client_id=c1&sig=abc")).toBeUndefined();
  });
});
