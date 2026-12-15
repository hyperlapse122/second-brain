import { afterEach, describe, expect, it, vi } from "vitest";
import { bearerCall, NetworkError, postTokenForm, SigninRequiredError } from "./oauth.ts";

afterEach(() => vi.unstubAllGlobals());

const fail = async (response: Response) => new Error(`refused ${response.status}`);

/** Answers each call with the next response, and records the bearer token it was given. */
function answers(...responses: Response[]) {
  const tokens: Array<string | null> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      tokens.push(new Headers(init?.headers).get("authorization"));
      return responses[tokens.length - 1]!;
    }),
  );
  return tokens;
}

const getToken = vi.fn(async (force: boolean) => (force ? "fresh" : "stale"));

describe("bearerCall", () => {
  it("repeats a call once with a refreshed token when the first is refused as unauthorized", async () => {
    const tokens = answers(new Response("", { status: 401 }), Response.json({ ok: true }));
    const response = await bearerCall(getToken, "https://api.example/x", {}, { fail, provider: "Example" });
    expect(await response.json()).toEqual({ ok: true });
    expect(tokens).toEqual(["Bearer stale", "Bearer fresh"]);
  });

  it("asks the owner to sign in again when the refreshed token is refused too", async () => {
    answers(new Response("", { status: 401 }), new Response("", { status: 401 }));
    await expect(bearerCall(getToken, "https://api.example/x", {}, { fail, provider: "Example" })).rejects.toBeInstanceOf(SigninRequiredError);
  });

  it("names the provider in the request to sign in again", async () => {
    answers(new Response("", { status: 401 }), new Response("", { status: 401 }));
    await expect(bearerCall(getToken, "https://api.example/x", {}, { fail, provider: "Example" })).rejects.toThrow(/^Example /);
  });

  it("treats a 404 as an error unless the caller says a missing resource is an answer", async () => {
    answers(new Response("", { status: 404 }));
    await expect(bearerCall(getToken, "https://api.example/x", {}, { fail, provider: "Example" })).rejects.toThrow("refused 404");
    answers(new Response("", { status: 404 }));
    expect(await bearerCall(getToken, "https://api.example/x", {}, { fail, nullOn404: true, provider: "Example" })).toBeNull();
  });

  it("keeps the caller's headers next to the bearer token", async () => {
    const seen: Headers[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => (seen.push(new Headers(init?.headers)), Response.json({}))));
    await bearerCall(getToken, "https://api.example/x", { headers: { prefer: "x" } }, { fail, provider: "Example" });
    expect(seen[0]!.get("prefer")).toBe("x");
    expect(seen[0]!.get("authorization")).toBe("Bearer stale");
  });
});

describe("a request that gets no answer", () => {
  it("is a NetworkError of the API call, whatever the fetch threw", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const failed = await bearerCall(getToken, "https://api.example/x", {}, { fail, provider: "Example" }).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(NetworkError);
    expect(failed).toMatchObject({ during: "api", cause: expect.any(TypeError) });
  });

  it("is a NetworkError of the token request when the token endpoint cannot be reached", async () => {
    const offline = (async () => Promise.reject(new DOMException("timed out", "TimeoutError"))) as unknown as typeof fetch;
    const failed = await postTokenForm({ url: "https://auth.example/token", label: "Example", signinErrors: new Set() }, {}, offline).catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(NetworkError);
    expect(failed).toMatchObject({ during: "token" });
  });
});
