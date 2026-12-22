import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ownerAccess } from "../domain/access.ts";
import { accountConnections, integrations, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";

const KEY = "test-key";
const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "test-key", GH_APP_CLIENT_ID: "gh-cid", GH_APP_CLIENT_SECRET: "gh-secret" }, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => database.current }));
vi.mock("../domain/enrich.ts", () => ({ enrichNote: async () => undefined }));

const { finishLogin, loginSiteForOAuthState, startAccountLogin, startIntegrationLogin } = await import("./integration-login.ts");
const { disconnectAccount, listAccounts } = await import("./accounts.ts");
const { createIntegration, listIntegrations, setIntegrationPaused, syncDueIntegrations, syncIntegration } = await import("./service.ts");
const { parseOAuthSecret, serializeOAuthSecret } = await import("./oauth.ts");
const { decryptString, encryptString } = await import("../lib/crypto.ts");

const access = ownerAccess("web");
const ORIGIN = "https://brain.example";

/** GitHub as this account sees it: a code for tokens, the account's name, no installation, and nothing to find. */
const github = { login: "octocat", refused: false, queries: [] as string[], unauthorized: undefined as undefined | (() => Promise<void>), refreshing: undefined as undefined | (() => Promise<unknown>), redeeming: undefined as undefined | (() => Promise<unknown>) };

async function answer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = String(input);
  if (url === "https://github.com/login/oauth/access_token") {
    const form = new URLSearchParams(String(init?.body));
    if (form.get("grant_type") === "refresh_token") {
      await github.refreshing?.();
      return github.refused ? Response.json({ error: "bad_refresh_token" }) : Response.json({ access_token: "ghu_2", expires_in: 28800, refresh_token: "ghr_2" });
    }
    await github.redeeming?.();
    return form.get("client_id") === "gh-cid" && form.get("code") === "c" && form.get("code_verifier")
      ? Response.json({ access_token: "ghu_1", expires_in: 28800, refresh_token: "ghr_1", scope: "" })
      : Response.json({ error: "bad_verification_code" });
  }
  if (url === "https://api.github.com/user") return Response.json({ login: github.login });
  if (url.includes("/user/installations")) {
    if (!github.unauthorized) return Response.json({ installations: [] });
    await github.unauthorized();
    return new Response("{}", { status: 401 });
  }
  const { variables } = JSON.parse(String(init?.body)) as { variables: { query?: string } };
  github.queries.push(variables.query ?? "");
  return Response.json({ data: { search: { issueCount: 0, discussionCount: 0, pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } });
}

let store: ReturnType<typeof testDb>;
const db = () => store.db;

beforeEach(async () => {
  Object.assign(github, { login: "octocat", refused: false, queries: [], unauthorized: undefined, refreshing: undefined, redeeming: undefined });
  vi.stubGlobal("fetch", vi.fn(answer));
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  store = testDb();
  database.current = store.db;
  await db().insert(workspaces).values([
    { id: "ws_1", slug: "work", name: "Work" },
    { id: "ws_2", slug: "home", name: "Home" },
  ]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const add = (workspace: string, repos = ["octo"]) => createIntegration(access, { provider: "github", name: "", workspace, secret: "", config: { scope: { involvement: "mine", repos } } });
const views = async () => (await listIntegrations(access)).map((i) => ({ status: i.status, label: i.config.label }));
const connection = () => db().select().from(accountConnections).get();
const rowOf = (id: string) => db().select().from(integrations).where(eq(integrations.id, id)).get();
const tokens = async () => parseOAuthSecret(await decryptString(KEY, (await connection())!.secretEnc)).tokens;

const started = async () => new URL((await startAccountLogin(access, "github", ORIGIN)).authorizationUrl).searchParams.get("state")!;
const signIn = async () => finishLogin(access, { state: await started(), code: "c" });

/** A stored login whose access token has expired, so the next call to GitHub has to refresh it. */
async function expire() {
  const secret = serializeOAuthSecret({ tokens: { refreshToken: "ghr_old", accessToken: "ghu_old", expiresAt: 0, scope: "" } });
  await db().update(accountConnections).set({ secretEnc: await encryptString(KEY, secret) });
}

describe("one sign-in for every workspace", () => {
  it("signs in through the deployed app and serves the connections of two workspaces", async () => {
    const [work, home] = [await add("work"), await add("home")];
    expect([work.status, home.status]).toEqual(["signin", "signin"]);

    const { authorizationUrl } = await startAccountLogin(access, "github", ORIGIN);
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ client_id: "gh-cid", redirect_uri: `${ORIGIN}/api/integration-oauth/callback`, code_challenge_method: "S256" });
    const state = url.searchParams.get("state")!;
    expect(await loginSiteForOAuthState(access, state)).toEqual({ kind: "account" });
    expect(await finishLogin(access, { state, code: "c" })).toEqual({ name: "GitHub" });

    expect(await tokens()).toMatchObject({ refreshToken: "ghr_1", accessToken: "ghu_1" });
    expect(await views()).toEqual([
      { status: "active", label: "octocat" },
      { status: "active", label: "octocat" },
    ]);
    expect((await syncIntegration(access, work.id)).error).toBeUndefined();
    expect((await syncIntegration(access, home.id)).error).toBeUndefined();
    expect((await rowOf(work.id))!.secretEnc).toBe("");
    expect(await listAccounts(access)).toEqual([{ provider: "github", account: "octocat", status: "active", lastError: null, workspaceIds: ["ws_1", "ws_2"] }]);
  });

  it("searches only the owners each workspace picked", async () => {
    const [work, home] = [await add("work", ["acme"]), await add("home", ["octocat", "acme/shared"])];
    await signIn();
    const queriesOf = async (id: string) => {
      github.queries = [];
      await syncIntegration(access, id);
      return [...new Set(github.queries.flatMap((q) => q.match(/\b(user|repo):[^\s)]+/g) ?? []))].sort();
    };

    expect(await queriesOf(work.id)).toEqual(["user:acme"]);
    expect(await queriesOf(home.id)).toEqual(["repo:acme/shared", "user:octocat"]);
  });

  it("refuses a connection that names no owner", async () => {
    await expect(add("work", [])).rejects.toThrow(/at least one owner/);
    await expect(createIntegration(access, { provider: "github", name: "", workspace: "work", secret: "", config: {} })).rejects.toThrow(/at least one owner/);
    expect(await listIntegrations(access)).toEqual([]);
  });

  it("puts rows that were waiting on their own sign-in back to work, and leaves paused ones paused", async () => {
    const [waiting, paused] = [await add("work"), await add("home")];
    await db().update(integrations).set({ status: "signin" }).where(eq(integrations.id, waiting.id));
    await setIntegrationPaused(access, paused.id, true);

    await signIn();

    expect([(await rowOf(waiting.id))!.status, (await rowOf(paused.id))!.status]).toEqual(["active", "paused"]);
  });

  it("keeps a row's own button from signing in", async () => {
    const row = await add("work");
    await expect(startIntegrationLogin(access, row.id, ORIGIN)).rejects.toThrow(/설정 → 계정/);
  });

  it("records a failed sign-in on the connection", async () => {
    const state = await started();
    await expect(finishLogin(access, { state, code: "wrong" })).rejects.toThrow(/GitHub sign-in failed/);
    expect(await connection()).toMatchObject({ status: "signin", account: null, oauthState: null, lastError: expect.stringMatching(/bad_verification_code/) });
    expect(await finishLogin(access, { state, code: "c" })).toBeNull();
  });

  it("finds nothing for a state that a later click replaced", async () => {
    const first = await started();
    const second = await started();
    expect(await finishLogin(access, { state: first, code: "c" })).toBeNull();
    expect(await finishLogin(access, { state: second, code: "c" })).toEqual({ name: "GitHub" });
  });

  it("forgets the sign-in on disconnect and keeps the connections, which wait for the next one", async () => {
    const row = await add("work");
    await signIn();

    await disconnectAccount(access, "github");
    await disconnectAccount(access, "github");

    expect(await connection()).toBeUndefined();
    expect(await views()).toEqual([{ status: "signin", label: "" }]);
    expect(await syncDueIntegrations()).toBe(0);
    expect((await syncIntegration(access, row.id)).error).toMatch(/설정 → 계정/);
    await signIn();
    expect((await syncIntegration(access, row.id)).error).toBeUndefined();
  });
});

describe("sign-ins that overlap", () => {
  async function disconnectAndStartAgain() {
    // Two connections made by hand are never made in the same millisecond; the test's might be.
    await db().update(accountConnections).set({ createdAt: 1 });
    await disconnectAccount(access, "github");
    return started();
  }

  it("does not bring back a disconnected sign-in when its refresh comes in after a new one started", async () => {
    const work = await add("work");
    await signIn();
    await expire();
    let state = "";
    github.refreshing = async () => (state = await disconnectAndStartAgain());

    expect((await syncIntegration(access, work.id)).error).toBeDefined();

    expect(await connection()).toMatchObject({ status: "signin", account: null, lastError: null });
    expect(await tokens()).toBeUndefined();
    expect(await finishLogin(access, { state, code: "c" })).toEqual({ name: "GitHub" });
    expect((await syncIntegration(access, work.id)).error).toBeUndefined();
  });

  it("reports a failure when the owner disconnected while the code was redeemed", async () => {
    const state = await started();
    github.redeeming = () => disconnectAccount(access, "github");

    await expect(finishLogin(access, { state, code: "c" })).rejects.toThrow(/disconnected/);

    expect(await connection()).toBeUndefined();
  });

  it("does not finish a disconnected sign-in on the one started after it", async () => {
    const first = await started();
    let second = "";
    github.redeeming = async () => {
      github.redeeming = undefined;
      second = await disconnectAndStartAgain();
    };

    await expect(finishLogin(access, { state: first, code: "c" })).rejects.toThrow(/disconnected/);

    expect(await connection()).toMatchObject({ status: "signin", account: null, lastError: null });
    expect(await finishLogin(access, { state: second, code: "c" })).toEqual({ name: "GitHub" });
  });

  it("finishes a second sign-in that started while the first redeemed its code", async () => {
    const first = await started();
    let second = "";
    github.redeeming = async () => {
      github.redeeming = undefined;
      second = await started();
    };

    expect(await finishLogin(access, { state: first, code: "c" })).toEqual({ name: "GitHub" });
    expect(await finishLogin(access, { state: second, code: "c" })).toEqual({ name: "GitHub" });

    expect(await connection()).toMatchObject({ status: "active", account: "octocat", lastError: null });
  });

  it("records why a sign-in failed when a newer one has only started", async () => {
    const first = await started();
    github.redeeming = async () => void (await started());

    await expect(finishLogin(access, { state: first, code: "wrong" })).rejects.toThrow(/bad_verification_code/);

    expect(await connection()).toMatchObject({ status: "signin", lastError: expect.stringMatching(/bad_verification_code/) });
  });

  it("leaves no error on a connection that a newer sign-in put to work", async () => {
    const first = await started();
    github.redeeming = async () => {
      github.redeeming = undefined;
      await signIn();
    };

    await expect(finishLogin(access, { state: first, code: "wrong" })).rejects.toThrow(/bad_verification_code/);

    expect(await connection()).toMatchObject({ status: "active", account: "octocat", lastError: null });
  });
});

describe("a sign-in GitHub no longer accepts", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Runs the sync through the waits between the reads of a refused refresh. */
  async function sync(id: string) {
    let done = false;
    const run = syncIntegration(access, id).finally(() => (done = true));
    while (!done) await vi.advanceTimersByTimeAsync(500);
    return run;
  }

  it("signs the connection out, so no row of the provider is due, and the failed row is only failed", async () => {
    const [work, home] = [await add("work"), await add("home")];
    await signIn();
    await expire();
    github.refused = true;

    expect((await sync(work.id)).error).toMatch(/설정 → 계정에서 다시 로그인/);

    expect(await connection()).toMatchObject({ status: "signin", lastError: expect.stringMatching(/bad_refresh_token/) });
    expect((await rowOf(work.id))!.status).toBe("error");
    expect((await rowOf(home.id))!.status).toBe("active");
    expect((await views()).map((v) => v.status)).toEqual(["signin", "signin"]);
    expect(await syncDueIntegrations()).toBe(0);
  });

  it("signs the connection out when GitHub refuses the tokens this run just refreshed", async () => {
    const work = await add("work");
    await signIn();
    github.unauthorized = async () => undefined;

    await sync(work.id);

    expect((await connection())!.status).toBe("signin");
  });

  it("leaves a sign-in that finished while the run was failing", async () => {
    const work = await add("work");
    await signIn();
    // The owner signs in again while the run waits for the answer that will fail it.
    let calls = 0;
    github.unauthorized = async () => {
      if (++calls === 2) await signIn();
    };

    expect((await sync(work.id)).error).toBeDefined();

    expect(await connection()).toMatchObject({ status: "active", lastError: null });
    expect(await tokens()).toMatchObject({ refreshToken: "ghr_1" });
  });

  it("takes the sign-in back when a slow refresh succeeds after another run gave up on it", async () => {
    const work = await add("work");
    await signIn();
    await expire();
    // The other run was refused the refresh token this one had used, and stopped waiting for the new tokens.
    github.refreshing = () => db().update(accountConnections).set({ status: "signin", lastError: "bad_refresh_token" });

    expect((await sync(work.id)).error).toBeUndefined();

    expect(await connection()).toMatchObject({ status: "active", lastError: null });
    expect(await tokens()).toMatchObject({ refreshToken: "ghr_2" });
  });
});

it("starts over from the lookback when another account signs in", async () => {
  const row = await add("work");
  await signIn();
  await syncIntegration(access, row.id);
  /** How many days back the first search of one more run reaches. */
  const reach = async () => {
    github.queries = [];
    await syncIntegration(access, row.id);
    return (Date.now() - Date.parse(/updated:(\S+)\.\./.exec(github.queries[0] ?? "")?.[1] ?? new Date().toISOString())) / 86_400_000;
  };
  // Once everything up to now is read, a later run of the same account has at most a moment to search.
  await db().update(integrations).set({ cursor: { ...(await rowOf(row.id))!.cursor, issues: { since: new Date(Date.now() - 86_400_000).toISOString() }, discussions: { since: new Date(Date.now() - 86_400_000).toISOString() } } });
  expect(await reach()).toBeLessThan(2);

  github.login = "other";
  await signIn();

  expect(await reach()).toBeGreaterThan(13);
});
