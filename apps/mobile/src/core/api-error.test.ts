import { describe, expect, it } from "vitest";
import { failureFromResponse, isRetryable, isSignedOut, toApiError } from "./api-error";

describe("failure mapping", () => {
  it("reads both error shapes", () => {
    expect(failureFromResponse(404, { error: { code: "not_found", message: "No note" } })).toMatchObject({ status: 404, code: "not_found", message: "No note" });
    expect(failureFromResponse(400, { error: "invalid_grant", error_description: "gone" })).toMatchObject({ code: "invalid_grant", message: "gone" });
    expect(failureFromResponse(502, "<html>")).toMatchObject({ code: "http_502" });
  });

  it("retries only what can succeed later", () => {
    const at = (status: number, code = "x") => failureFromResponse(status, { error: { code, message: "" } });
    expect([408, 429, 500, 503].map((status) => isRetryable(at(status)))).toEqual([true, true, true, true]);
    expect([400, 403, 404, 413].map((status) => isRetryable(at(status)))).toEqual([false, false, false, false]);
    expect(isRetryable(toApiError(new TypeError("Network request failed")))).toBe(true);
  });

  it("knows a signed-out answer", () => {
    expect(isSignedOut(failureFromResponse(401, null))).toBe(true);
    expect(isSignedOut(failureFromResponse(403, null))).toBe(false);
  });
});
