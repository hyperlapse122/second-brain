import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ownerAccess } from "../domain/access.ts";
import { accountConnections } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";

const KEY = "test-key";
const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "test-key", GH_APP_CLIENT_ID: "cid", GH_APP_CLIENT_SECRET: "cs" }, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => database.current }));

const { listGithubOwners } = await import("./github-owners.ts");
const { serializeOAuthSecret } = await import("./oauth.ts");
const { encryptString } = await import("../lib/crypto.ts");

const access = ownerAccess("web");
const installation = (login: string, type: string, over: Record<string, unknown> = {}) => ({ id: login.length, updated_at: "2026-12-01T00:00:00Z", repository_selection: "all", app_slug: "brain", account: { login, type }, ...over });

/** What GitHub lists for the signed-in account, a page at a time. */
const github = { installations: [] as unknown[], organizations: [] as { login: string }[], organizationsStatus: 200, organizationsRefusal: { message: "no", headers: {} as Record<string, string> }, installationsStatus: 200 };

async function answer(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input));
  if (url.pathname === "/login/oauth/access_token") return Response.json({ error: "bad_refresh_token" });
  const page = <T>(items: T[]) => items.slice((Number(url.searchParams.get("page")) - 1) * 100, Number(url.searchParams.get("page")) * 100);
  if (url.pathname === "/user/installations") {
    return github.installationsStatus === 200 ? Response.json({ installations: page(github.installations) }) : Response.json({ message: "no" }, { status: github.installationsStatus });
  }
  if (url.pathname === "/user/orgs") return github.organizationsStatus === 200 ? Response.json(page(github.organizations)) : Response.json({ message: github.organizationsRefusal.message }, { status: github.organizationsStatus, headers: github.organizationsRefusal.headers });
  return new Response("{}", { status: 404 });
}

let store: ReturnType<typeof testDb>;
const connection = () => store.db.select().from(accountConnections).get();

async function signedIn(expiresAt = 9e15) {
  const secretEnc = await encryptString(KEY, serializeOAuthSecret({ tokens: { refreshToken: "r", accessToken: "a", expiresAt, scope: "" } }));
  await store.db.insert(accountConnections).values({ provider: "github", account: "Octocat", secretEnc, status: "active" });
}

beforeEach(() => {
  Object.assign(github, { installations: [], organizations: [], organizationsStatus: 200, organizationsRefusal: { message: "no", headers: {} }, installationsStatus: 200 });
  vi.stubGlobal("fetch", vi.fn(answer));
  store = testDb();
  database.current = store.db;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("listGithubOwners", () => {
  it("merges the account, the app's installations, and the organizations", async () => {
    await signedIn();
    github.installations = [
      installation("octocat", "User", { repository_selection: "selected" }),
      installation("Acme", "Organization"),
      installation("frozen", "Organization", { suspended_at: "2026-12-02T00:00:00Z" }),
      { ...installation("enterprise", "Organization"), account: { name: "An enterprise" } },
    ];
    github.organizations = [{ login: "acme" }, { login: "plain" }];

    expect(await listGithubOwners(access)).toEqual({
      signedIn: true,
      account: "Octocat",
      installUrl: "https://github.com/apps/brain/installations/new",
      owners: [
        { login: "Octocat", kind: "user", installed: "selected" },
        { login: "Acme", kind: "organization", installed: "all" },
        { login: "frozen", kind: "organization", installed: "suspended" },
        { login: "plain", kind: "organization", installed: "none" },
      ],
    });
  });

  it("reads every page of both lists", async () => {
    await signedIn();
    github.installations = Array.from({ length: 101 }, (_, i) => installation(`i${i}`, "Organization"));
    github.organizations = Array.from({ length: 101 }, (_, i) => ({ login: `o${i}` }));

    const result = await listGithubOwners(access);

    expect(result.signedIn && result.owners.map((o) => o.login)).toEqual(expect.arrayContaining(["i100", "o100"]));
  });

  it.each([403, 404])("goes by the installations when GitHub answers %i about organizations", async (status) => {
    await signedIn();
    github.installations = [installation("acme", "Organization")];
    github.organizationsStatus = status;

    const result = await listGithubOwners(access);

    expect(result.signedIn && result.owners.map((o) => o.login)).toEqual(["Octocat", "acme"]);
  });

  it.each([
    ["the hourly limit", { message: "API rate limit exceeded for user ID 1.", headers: { "x-ratelimit-remaining": "0" } }],
    ["a secondary limit", { message: "You have exceeded a secondary rate limit.", headers: {} }],
    ["a limit that says when to come back", { message: "Slow down", headers: { "retry-after": "60" } }],
  ])("says so when %s keeps the organizations out of the list", async (_limit, refusal) => {
    await signedIn();
    Object.assign(github, { organizationsStatus: 403, organizationsRefusal: refusal });

    await expect(listGithubOwners(access)).rejects.toThrow(refusal.message);
  });

  it("does not pass off a failing organization list as an empty one", async () => {
    await signedIn();
    github.organizationsStatus = 500;

    await expect(listGithubOwners(access)).rejects.toThrow(/GitHub answered 500: no$/);
  });

  it("knows no install address while the app is installed nowhere", async () => {
    await signedIn();

    expect(await listGithubOwners(access)).toMatchObject({ installUrl: null, owners: [{ login: "Octocat", installed: "none" }] });
  });

  it("says to sign in when there is no sign-in", async () => {
    expect(await listGithubOwners(access)).toMatchObject({ signedIn: false, reason: expect.stringMatching(/설정 → 계정/) });
  });

  it("marks the connection signed out when GitHub no longer accepts it", async () => {
    vi.useFakeTimers();
    await signedIn(0);
    let done = false;
    const listed = listGithubOwners(access).finally(() => (done = true));
    while (!done) await vi.advanceTimersByTimeAsync(500);

    expect(await listed).toMatchObject({ signedIn: false });
    expect(await connection()).toMatchObject({ status: "signin", lastError: expect.stringMatching(/bad_refresh_token/) });
  });
});
