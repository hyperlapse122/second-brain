import { describe, expect, it, vi } from "vitest";
import { authorityUrl, buildAuthorizeUrl, codeRedemption, coversScopes, M365_SCOPES, M365Tokens, m365ConfigSchema, parseM365Secret, pkceChallenge, requestToken, serializeM365Secret, SigninRequiredError, type M365Secret } from "./m365-auth.ts";
import { readCapped } from "../lib/read-capped.ts";
import { advance, externalIdOf, inboxUrl, listFresh, previewMail, readCursor, selectFresh, toGraphTime, type GraphCursor, type GraphMessage } from "./m365-graph.ts";

const TENANT = "7b5f3fb3-fa67-4870-aa34-d9dfa4e18bad";
const CLIENT = "6d9c8f47-81f2-4b7f-a4e9-548c3c837f79";

describe("m365 config", () => {
  it("accepts the stored row exactly as written: no upn yet, mail policy present", () => {
    const stored = {
      tenantId: TENANT,
      clientId: CLIENT,
      label: "JPI Healthcare Outlook",
      mail: { triage: { mode: "model", model: "clef-flash", instructions: "...", threshold: 0.5 }, attachments: true },
    };
    const parsed = m365ConfigSchema.parse(stored);
    expect(parsed).toEqual({ ...stored, chat: { triage: { mode: "model", model: "clef-flash", instructions: "", threshold: 0.5 } } });
    expect(parsed.upn).toBeUndefined();
  });

  it("fills the policy and label when absent, and takes a verified domain as the tenant", () => {
    const parsed = m365ConfigSchema.parse({ tenantId: "contoso.onmicrosoft.com", clientId: CLIENT });
    expect(parsed.mail.triage.mode).toBe("heuristic");
    expect(parsed.label).toBe("");
  });

  it.each([{ tenantId: "not a tenant", clientId: CLIENT }, { tenantId: TENANT, clientId: "nope" }, { tenantId: "", clientId: CLIENT }])("rejects %j", (bad) => {
    expect(m365ConfigSchema.safeParse(bad).success).toBe(false);
  });
});

describe("one Microsoft sign-in", () => {
  it("asks consent for the mailbox, the Teams chats, the Outlook calendar, linked files, Azure RMS, and the MIP sync service in one authorize request", () => {
    expect(M365_SCOPES.login.split(" ")).toEqual(
      expect.arrayContaining(["offline_access", "Mail.Read", "Chat.Read", "Calendars.Read", "Files.Read.All", "https://aadrm.com/user_impersonation", "https://syncservice.o365syncservice.com/UnifiedPolicy.User.Read"]),
    );
  });

  it("keeps file access out of what redeem and refresh require, so a login from before it still syncs", () => {
    for (const scope of [M365_SCOPES.redeem, M365_SCOPES.graph]) expect(scope).not.toContain("Files.Read");
  });

  it("redeems and refreshes for Graph alone, with both mail and chat permissions", () => {
    for (const scope of [M365_SCOPES.redeem, M365_SCOPES.graph]) {
      expect(scope.split(" ")).toEqual(expect.arrayContaining(["Mail.Read", "Chat.Read"]));
      expect(scope).not.toMatch(/:\/\//);
      expect(scope).not.toMatch(/Calendars/);
    }
  });

  it("keeps a mail policy and a chat policy on the one row", () => {
    const parsed = m365ConfigSchema.parse({ tenantId: TENANT, clientId: CLIENT });
    expect(parsed.mail.triage.mode).toBe("heuristic");
    expect(parsed.chat.triage.mode).toBe("model");
  });

  it("compares scopes without case, the Graph resource prefix, or the OpenID scopes", () => {
    expect(coversScopes("https://graph.microsoft.com/mail.read chat.read User.Read", M365_SCOPES.graph)).toBe(true);
    expect(coversScopes("openid profile User.Read Mail.Read email", M365_SCOPES.graph)).toBe(false);
  });
});

describe("m365 secret", () => {
  it("reads the empty string as no secret", () => {
    expect(parseM365Secret("")).toEqual({});
  });
  it("round-trips tokens and a pending login", () => {
    const secret: M365Secret = { tokens: { refreshToken: "r", accessToken: "a", expiresAt: 1, scope: "s" }, pending: { verifier: "v", redirectUri: "https://x/cb" } };
    expect(parseM365Secret(serializeM365Secret(secret))).toEqual(secret);
  });
});

const tokenReply = (body: object, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

describe("requestToken", () => {
  it("posts form-encoded to the tenant's endpoint and never sends a client secret", async () => {
    const fetchImpl = tokenReply({ access_token: "A", refresh_token: "R", expires_in: 3600, scope: "x" });
    const out = await requestToken({ tenantId: TENANT, clientId: CLIENT }, { grant_type: "authorization_code", code: "c", code_verifier: "v" }, fetchImpl);
    expect(out).toMatchObject({ access_token: "A", refresh_token: "R", expires_in: 3600 });
    const [url, init] = vi.mocked(fetchImpl).mock.calls[0]!;
    expect(url).toBe(authorityUrl(TENANT, "token"));
    const body = String(init?.body);
    expect(body).toContain(`client_id=${CLIENT}`);
    expect(body).not.toContain("client_secret");
  });

  it("turns invalid_grant into a sign-in request and other errors into plain ones", async () => {
    await expect(requestToken({ tenantId: TENANT, clientId: CLIENT }, {}, tokenReply({ error: "invalid_grant", error_description: "AADSTS70008: expired\r\nTrace ID: x" }, 400))).rejects.toBeInstanceOf(SigninRequiredError);
    const other = requestToken({ tenantId: TENANT, clientId: CLIENT }, {}, tokenReply({ error: "invalid_client", error_description: "bad client\r\nTrace ID: x" }, 401));
    await expect(other).rejects.toThrow(/invalid_client.*bad client/);
    await expect(other).rejects.not.toBeInstanceOf(SigninRequiredError);
  });

});

/** An in-memory secret with the compare-and-swap semantics of patchIntegrationSecret. */
function store(initial: M365Secret) {
  let plain = serializeM365Secret(initial);
  return { read: () => parseM365Secret(plain), patch: async (change: (c: string) => string | Promise<string>) => (plain = await change(plain)) };
}
const GRANTED = "User.Read Mail.Read Chat.Read openid profile email";
const stale = { refreshToken: "r1", accessToken: "a1", expiresAt: 1000, scope: GRANTED };

describe("M365Tokens", () => {
  it("returns a valid access token without calling Microsoft", async () => {
    const fetchImpl = tokenReply({});
    const s = store({ tokens: { ...stale, expiresAt: 10_000_000 } });
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 1_000_000, fetchImpl });
    expect(await tokens.graph()).toBe("a1");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps a valid token from a login without calendar consent, so mail and chats go on syncing", async () => {
    const fetchImpl = tokenReply({});
    const s = store({ tokens: { ...stale, expiresAt: 10_000_000, scope: "openid profile email User.Read Mail.Read Chat.Read" } });
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 1_000_000, fetchImpl });
    expect(await tokens.graph()).toBe("a1");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("refreshes a token near expiry and stores the rotated pair, keeping a pending login", async () => {
    const s = store({ tokens: stale, pending: { verifier: "v", redirectUri: "u" } });
    const fetchImpl = tokenReply({ access_token: "a2", refresh_token: "r2", expires_in: 3600 });
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl });
    expect(await tokens.graph()).toBe("a2");
    expect(s.read()).toEqual({ tokens: { refreshToken: "r2", accessToken: "a2", expiresAt: 5000 + 3_600_000, scope: M365_SCOPES.graph }, pending: { verifier: "v", redirectUri: "u" } });
  });

  it("adopts the tokens another run saved first instead of overwriting them", async () => {
    const s = store({ tokens: stale });
    const fetchImpl = vi.fn(async () => {
      // The other run's refresh lands while this one's request is in flight.
      await s.patch(() => serializeM365Secret({ tokens: { refreshToken: "rW", accessToken: "aW", expiresAt: 9e12, scope: GRANTED } }));
      return new Response(JSON.stringify({ access_token: "aL", refresh_token: "rL", expires_in: 3600 }));
    }) as unknown as typeof fetch;
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl });
    expect(await tokens.graph()).toBe("aW");
    expect(s.read().tokens?.refreshToken).toBe("rW");
  });

  it("does not refresh a valid token only because it lacks file access", async () => {
    const s = store({ tokens: { ...stale, expiresAt: 10_000_000, scope: "User.Read Mail.Read Chat.Read openid profile email" } });
    const fetchImpl = tokenReply({});
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl });
    expect(await tokens.graph()).toBe("a1");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("widens a login from before mail and chats shared a row with a refresh, without a new sign-in", async () => {
    const s = store({ tokens: { ...stale, expiresAt: 10_000_000, scope: "openid profile User.Read Mail.Read" } });
    const fetchImpl = tokenReply({ access_token: "a2", expires_in: 3600, scope: GRANTED });
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl });
    expect(await tokens.graph()).toBe("a2");
    expect(s.read().tokens).toMatchObject({ refreshToken: "r1", accessToken: "a2", scope: GRANTED });
  });

  it("asks to sign in when a refresh cannot widen the login because the account never consented", async () => {
    const s = store({ tokens: { ...stale, expiresAt: 10_000_000, scope: "User.Read Mail.Read" } });
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl: tokenReply({ access_token: "a2", expires_in: 3600, scope: "User.Read Mail.Read" }) });
    await expect(tokens.graph()).rejects.toBeInstanceOf(SigninRequiredError);
    const refused = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl: tokenReply({ error: "invalid_grant", error_description: "AADSTS65001: consent" }, 400) });
    await expect(refused.graph()).rejects.toBeInstanceOf(SigninRequiredError);
  });

  it("leaves a narrower token another run stored to the next refresh instead of asking to sign in", async () => {
    const s = store({ tokens: { ...stale, expiresAt: 10_000_000, scope: "User.Read Mail.Read" } });
    const fetchImpl = vi.fn(async () => {
      // A run still asking for the narrower scope stores its token while this one's wider refresh is in flight.
      await s.patch(() => serializeM365Secret({ tokens: { refreshToken: "rW", accessToken: "aW", expiresAt: 9e12, scope: "User.Read Mail.Read" } }));
      return new Response(JSON.stringify({ access_token: "aL", expires_in: 3600, scope: GRANTED }));
    }) as unknown as typeof fetch;
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl });
    expect(await tokens.graph()).toBe("aW");
  });

  it("asks to sign in when there are no tokens or the refresh is refused", async () => {
    const none = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: {}, patch: store({}).patch, now: () => 0 });
    await expect(none.graph()).rejects.toBeInstanceOf(SigninRequiredError);
    const s = store({ tokens: stale });
    const refused = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl: tokenReply({ error: "invalid_grant" }, 400) });
    await expect(refused.graph()).rejects.toBeInstanceOf(SigninRequiredError);
  });

  it("gets another resource's token and stores a rotated refresh token only if nobody rotated first", async () => {
    const s = store({ tokens: stale });
    const fetchImpl = tokenReply({ access_token: "rms", refresh_token: "r9", expires_in: 3600 });
    const tokens = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: s.read(), patch: s.patch, now: () => 5000, fetchImpl });
    expect(await tokens.resource("https://aadrm.com/user_impersonation")).toBe("rms");
    expect(s.read().tokens).toMatchObject({ refreshToken: "r9", accessToken: "a1" });
    const raced = store({ tokens: stale });
    const losing = new M365Tokens({ config: { tenantId: TENANT, clientId: CLIENT }, secret: raced.read(), patch: raced.patch, now: () => 5000, fetchImpl: vi.fn(async () => {
      await raced.patch(() => serializeM365Secret({ tokens: { ...stale, refreshToken: "rW" } }));
      return new Response(JSON.stringify({ access_token: "rms", refresh_token: "r9", expires_in: 3600 }));
    }) as unknown as typeof fetch });
    await losing.resource("https://aadrm.com/user_impersonation");
    expect(raced.read().tokens?.refreshToken).toBe("rW");
  });
});

const msg = (id: string, at: string): GraphMessage => ({ id, receivedDateTime: at, internetMessageId: `<${id}@x>` });

describe("Graph cursor", () => {
  it("starts three days back on the first run and reads a saved cursor back", () => {
    const now = Date.parse("2026-12-14T00:00:00Z");
    expect(readCursor({}, now)).toEqual({ since: "2026-12-11T00:00:00Z", atSince: [], ids: "immutable" });
    expect(readCursor({ since: "2026-12-13T01:02:03Z", atSince: ["a", 5], ids: "immutable" }, now)).toEqual({ since: "2026-12-13T01:02:03Z", atSince: ["a"], ids: "immutable" });
    expect(readCursor({ since: "garbage" }, now).since).toBe("2026-12-11T00:00:00Z");
    expect(toGraphTime(Date.parse("2026-12-14T00:00:00.123Z"))).toBe("2026-12-14T00:00:00Z");
  });

  it("lists the stamp of a cursor saved with regular ids again, since immutable ids cannot match them", () => {
    const now = Date.parse("2026-12-14T00:00:00Z");
    expect(readCursor({ since: "2026-12-13T01:02:03Z", atSince: ["regular"] }, now)).toEqual({ since: "2026-12-13T01:02:03Z", atSince: [], ids: "immutable" });
    expect(readCursor({ since: "2026-12-13T01:02:03Z", atSince: [] }, now)).toEqual({ since: "2026-12-13T01:02:03Z", atSince: [], ids: "immutable" });
  });

  it("asks for the oldest messages at or after the cursor, making room for ones already handled", () => {
    const url = inboxUrl({ since: "2026-12-13T01:02:03Z", atSince: ["a", "b"], ids: "immutable" }, 10);
    expect(url).toContain("/me/mailFolders/inbox/messages?");
    expect(url).toContain(`$filter=${encodeURIComponent("receivedDateTime ge 2026-12-13T01:02:03Z")}`);
    expect(url).toContain("$orderby=receivedDateTime%20asc");
    expect(url).toContain("$top=12");
  });

  it("skips messages handled at the cursor's own stamp and bounds the batch", () => {
    const cursor: GraphCursor = { since: "T1", atSince: ["a"], ids: "immutable" };
    const page = [msg("a", "T1"), msg("b", "T1"), msg("c", "T2"), msg("d", "T3")];
    expect(selectFresh(cursor, page, 2).map((m) => m.id)).toEqual(["b", "c"]);
  });

  it("moves forward message by message, collecting ids that share a stamp", () => {
    let cursor: GraphCursor = { since: "2026-12-01T00:00:00Z", atSince: [], ids: "immutable" };
    for (const m of [msg("a", "2026-12-02T00:00:00Z"), msg("b", "2026-12-02T00:00:00Z"), msg("c", "2026-12-03T00:00:00Z")]) cursor = advance(cursor, m);
    expect(cursor).toEqual({ since: "2026-12-03T00:00:00Z", atSince: ["c"], ids: "immutable" });
    expect(advance(cursor, msg("late", "2026-12-01T00:00:00Z"))).toBe(cursor);
  });

  it("walks a backlog across runs without repeating or skipping a message", () => {
    const inbox = ["a", "b", "c", "d", "e"].map((id, i) => msg(id, i < 3 ? "2026-12-02T00:00:00Z" : `2026-12-0${i}T00:00:00Z`));
    let cursor: GraphCursor = { since: "2026-12-01T00:00:00Z", atSince: [], ids: "immutable" };
    const seen: string[] = [];
    for (let run = 0; run < 5; run++) {
      const page = inbox.filter((m) => Date.parse(m.receivedDateTime) >= Date.parse(cursor.since));
      for (const m of selectFresh(cursor, page, 2)) {
        seen.push(m.id);
        cursor = advance(cursor, m);
      }
    }
    expect(seen).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("identifies a message by its Message-ID, or by the Graph id when there is none", () => {
    expect(externalIdOf({ id: "g1", receivedDateTime: "T", internetMessageId: " <m@x> " })).toBe("<m@x>");
    expect(externalIdOf({ id: "g1", receivedDateTime: "T" })).toBe("m365:g1");
  });
});

describe("listFresh", () => {
  const STAMP = "2026-12-01T00:00:00Z";
  const at = (n: number): GraphMessage => ({ id: `m${n}`, receivedDateTime: STAMP });

  it("follows nextLink past a full page of messages already handled at the cursor's stamp", async () => {
    const cursor: GraphCursor = { since: STAMP, atSince: Array.from({ length: 50 }, (_, i) => `m${i}`), ids: "immutable" };
    const pages: Record<string, { value: GraphMessage[]; "@odata.nextLink"?: string }> = {
      first: { value: Array.from({ length: 50 }, (_, i) => at(i)), "@odata.nextLink": "second" },
      second: { value: Array.from({ length: 10 }, (_, i) => at(50 + i)) },
    };
    const getPage = vi.fn(async (url: string) => pages[url.startsWith("https://") ? "first" : url]!);
    const fresh = await listFresh(cursor, 10, getPage);
    expect(fresh.map((m) => m.id)).toEqual(Array.from({ length: 10 }, (_, i) => `m${50 + i}`));
    expect(getPage).toHaveBeenCalledTimes(2);
  });

  it("stops at the first page once it has enough", async () => {
    const getPage = vi.fn(async () => ({ value: [at(1), at(2)], "@odata.nextLink": "more" }));
    expect(await listFresh({ since: STAMP, atSince: [], ids: "immutable" }, 2, getPage)).toHaveLength(2);
    expect(getPage).toHaveBeenCalledTimes(1);
  });
});

describe("oversize messages", () => {

  it("stops reading a body past the cap, by header or by counting", async () => {
    expect(await readCapped(new Response("x".repeat(10)), 100)).toHaveLength(10);
    expect(await readCapped(new Response("x".repeat(200)), 100)).toBeNull();
    expect(await readCapped(new Response("x", { headers: { "content-length": "999" } }), 100)).toBeNull();
  });

  it("builds a stand-in mail from the list entry", () => {
    const mail = previewMail({ id: "g", receivedDateTime: "2026-12-01T00:00:00Z", subject: "Big", bodyPreview: "hello", from: { emailAddress: { name: "Ann", address: "ann@x.com" } } });
    expect(mail).toMatchObject({ subject: "Big", date: "2026-12-01T00:00:00Z", from: { name: "Ann", address: "ann@x.com" }, attachments: [] });
    expect(mail.text).toContain("hello");
  });
});

describe("sign-in request", () => {
  it("derives the PKCE S256 challenge of the RFC 7636 example", async () => {
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("builds the authorize URL of a public client: PKCE S256, state, one consent for every resource, no secret", () => {
    const url = new URL(buildAuthorizeUrl({ tenantId: TENANT, clientId: CLIENT, redirectUri: "https://brain.h82.dev/api/integration-oauth/callback", state: "st", challenge: "ch", scope: M365_SCOPES.login }));
    expect(url.origin + url.pathname).toBe(`https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/authorize`);
    const q = url.searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      client_id: CLIENT,
      response_type: "code",
      redirect_uri: "https://brain.h82.dev/api/integration-oauth/callback",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
      scope: M365_SCOPES.login,
    });
    expect(q.has("client_secret")).toBe(false);
  });

  it("redeems the code for Graph scopes only, because Entra refuses a token request that spans resources", async () => {
    const form = codeRedemption({ code: "c", redirectUri: "https://brain.h82.dev/api/integration-oauth/callback", verifier: "v", scope: M365_SCOPES.redeem });
    expect(form).toEqual({
      grant_type: "authorization_code",
      code: "c",
      redirect_uri: "https://brain.h82.dev/api/integration-oauth/callback",
      code_verifier: "v",
      scope: "openid profile offline_access User.Read Mail.Read Chat.Read",
    });
    const fetchImpl = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify({ access_token: "a", refresh_token: "r", expires_in: 3600 })));
    await requestToken({ tenantId: TENANT, clientId: CLIENT }, form, fetchImpl as typeof fetch);
    const sent = new URLSearchParams(String(fetchImpl.mock.calls[0]![1]!.body));
    const resources = new Set(sent.get("scope")!.split(" ").filter((s) => s.includes("://")));
    expect(resources.size).toBe(0);
    expect(sent.has("client_secret")).toBe(false);
  });
});
