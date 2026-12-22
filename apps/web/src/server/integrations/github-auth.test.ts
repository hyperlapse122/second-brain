import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("cloudflare:workers", () => ({ env: {} }));

import { githubApp, GithubTokens } from "./github-auth.ts";
import { parseOAuthSecret, serializeOAuthSecret, SigninRequiredError, type OAuthSecret } from "./oauth.ts";

const NOW = Date.parse("2026-12-22T00:00:00Z");
const login = (n: number, expiresAt = NOW - 1000): OAuthSecret => ({ tokens: { refreshToken: `r${n}`, accessToken: `a${n}`, expiresAt, scope: "" } });

/** One stored login that several runs share, as the row's `secret_enc` is. */
function row(secret: OAuthSecret) {
  let stored = serializeOAuthSecret(secret);
  const run = (wait: (ms: number) => Promise<void> = async () => undefined) =>
    new GithubTokens({ app: { clientId: "cid", clientSecret: "cs" }, secret: parseOAuthSecret(stored), now: () => NOW, wait, patch: async (change) => (stored = await change(stored)) });
  return { run, stored: () => parseOAuthSecret(stored), store: (secret: OAuthSecret) => (stored = serializeOAuthSecret(secret)) };
}

/** GitHub's token endpoint: a refresh token works once, and a refusal is a 200 with an error in it. */
function github(valid: string) {
  let current = valid;
  let n = 1;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: unknown, init?: RequestInit) => {
      if (new Headers(init?.headers).get("accept") !== "application/json") return new Response("access_token=form&token_type=bearer");
      if (new URLSearchParams(String(init?.body)).get("refresh_token") !== current) return Response.json({ error: "bad_refresh_token", error_description: "The refresh token passed is incorrect or expired." });
      n++;
      current = `r${n}`;
      return Response.json({ access_token: `a${n}`, expires_in: 28800, refresh_token: current, refresh_token_expires_in: 15897600, scope: "", token_type: "bearer" });
    }),
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("GithubTokens", () => {
  it("refreshes a stale token and stores the new refresh token with it", async () => {
    github("r1");
    const shared = row(login(1));
    expect(await shared.run().access()).toBe("a2");
    expect(shared.stored().tokens).toMatchObject({ refreshToken: "r2", accessToken: "a2", expiresAt: NOW + 28_800_000 });
  });

  it("adopts the login another run refreshed first instead of asking for a sign-in", async () => {
    github("r1");
    const shared = row(login(1));
    const [first, second] = [shared.run(), shared.run()];
    expect(await first.access()).toBe("a2");
    expect(await second.access()).toBe("a2");
    expect(shared.stored().tokens).toMatchObject({ refreshToken: "r2" });
  });

  it("refreshes once for requests that find the token stale together", async () => {
    github("r1");
    const run = row(login(1)).run();
    expect(await Promise.all([run.access(), run.access()])).toEqual(["a2", "a2"]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("waits for a winner that stores its login late", async () => {
    github("r2");
    const shared = row(login(1));
    const waits: number[] = [];
    const wait = async (ms: number) => {
      waits.push(ms);
      if (waits.length === 3) shared.store(login(2, NOW + 1_000_000));
    };
    expect(await shared.run(wait).access()).toBe("a2");
    expect(waits).toEqual([2000, 2000, 2000]);
  });

  it("asks for a sign-in, naming GitHub, when the refresh token is refused and nobody ever replaces it", async () => {
    github("something-else");
    const waits: number[] = [];
    await expect(row(login(1)).run(async (ms) => void waits.push(ms)).access()).rejects.toThrow(SigninRequiredError);
    expect(waits).toEqual([2000, 2000, 2000, 2000]);
    await expect(row({}).run().access()).rejects.toThrow(/GitHub/);
  });
});

it("names the missing Worker secrets", () => {
  expect(() => githubApp({ GH_APP_CLIENT_ID: "x" })).toThrow(/GH_APP_CLIENT_ID and GH_APP_CLIENT_SECRET/);
});
