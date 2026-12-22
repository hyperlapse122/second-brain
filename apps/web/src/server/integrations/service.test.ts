import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ownerAccess } from "../domain/access.ts";
import { integrations, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import { decryptString, encryptString } from "../lib/crypto.ts";
import { parseOAuthSecret, serializeOAuthSecret } from "./oauth.ts";

const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "test-key", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "csecret" }, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: () => database.current }));

const { syncIntegration, updateIntegration } = await import("./service.ts");
const { finishLogin, startIntegrationLogin } = await import("./integration-login.ts");

const access = ownerAccess("web");
let store: ReturnType<typeof testDb>;
const db = () => store.db;
const rowOf = (id: string) => db().select().from(integrations).where(eq(integrations.id, id)).get();

beforeEach(async () => {
  store = testDb();
  database.current = store.db;
  await db().insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const addRow = (provider: "imap" | "m365" | "google" | "notion", config: Record<string, unknown> = {}) =>
  db().insert(integrations).values({ id: "int_1", provider, name: "Old", workspaceId: "ws_1", secretEnc: "", status: "active", config }).returning().get();

describe("updateIntegration", () => {
  it("stores each block at its path and shows it back", async () => {
    await addRow("m365", { label: "Work" });
    const view = await updateIntegration(access, "int_1", { mail: { attachments: false }, chat: { triage: { mode: "all" } } });
    expect(view.mail?.attachments).toBe(false);
    expect(view.chat?.triage.mode).toBe("all");
    expect(view.config).toEqual({ label: "Work" });
    expect((await rowOf("int_1"))?.config).toMatchObject({ label: "Work", mail: { attachments: false }, chat: { triage: { mode: "all" } } });
  });

  it("replaces Drive selectors whole at config.sources", async () => {
    await addRow("google", { sources: [{ kind: "shared" }] });
    const view = await updateIntegration(access, "int_1", { drive: { sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] } });
    expect(view.drive).toEqual({ sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] });
    expect((await rowOf("int_1"))?.config).toEqual({ sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] });
  });

  it("writes nothing when one block of the patch does not belong to the provider", async () => {
    const before = await addRow("m365", { label: "Work" });
    await expect(updateIntegration(access, "int_1", { name: "New", mail: { attachments: false }, drive: { sources: [{ kind: "shared" }] } })).rejects.toThrow("m365 has no Drive sources");
    expect(await rowOf("int_1")).toEqual(before);
  });

  it("checks the name before the blocks", async () => {
    await addRow("notion");
    await expect(updateIntegration(access, "int_1", { name: "  ", mail: { attachments: false } })).rejects.toThrow("The name cannot be empty");
  });

  it("renames without touching config when no block is named", async () => {
    const before = await addRow("imap", { host: "h", mail: { attachments: false } });
    const view = await updateIntegration(access, "int_1", { name: " New " });
    expect(view.name).toBe("New");
    expect((await rowOf("int_1"))?.config).toEqual(before.config);
  });

  it("keeps the account of a sign-in that finishes during the save", async () => {
    await addRow("google", { sources: [{ kind: "shared" }], email: "a@example.com", label: "a@example.com" });
    let queries = 0;
    store.hooks.beforeQuery = async () => {
      if (queries++ !== 1) return;
      store.hooks.beforeQuery = undefined;
      await db().update(integrations).set({ config: { sources: [{ kind: "shared" }], email: "b@example.com", label: "b@example.com" } });
    };

    await updateIntegration(access, "int_1", { drive: { sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }] } });

    expect((await rowOf("int_1"))?.config).toEqual({ sources: [{ kind: "folder", id: "1aBcDeFgHiJkLm" }], email: "b@example.com", label: "b@example.com" });
  });
});

describe("a sync that overlaps a sign-in", () => {
  const GRAPH_SCOPES = "User.Read Mail.Read Chat.Read Calendars.Read";
  const ACCOUNT_CONFIG = {
    google: { sources: [{ kind: "shared" }], email: "a@example.com", label: "a@example.com" },
    m365: { tenantId: "example.com", clientId: "11111111-2222-3333-4444-555555555555", upn: "a@example.com", label: "a@example.com" },
  };

  /** A row signed in as a@example.com. */
  async function signedIn(provider: "google" | "m365", { expiresAt = Date.now() + 3_600_000 } = {}) {
    await addRow(provider, ACCOUNT_CONFIG[provider]);
    const secret = serializeOAuthSecret({ tokens: { refreshToken: "refresh-old", accessToken: "access-old", expiresAt, scope: GRAPH_SCOPES } });
    await db().update(integrations).set({ secretEnc: await encryptString("test-key", secret), cursor: { from: "a" } });
  }

  /** The provider's answers: the code "b" signs in b@example.com, a refresh is refused, and every listing is empty. `during` runs once, inside the sync's first request. */
  function answers({ during, listing = 200 }: { during: () => Promise<unknown>; listing?: number }) {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let ran = false;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const form = new URLSearchParams(String(init?.body));
      const code = form.get("code");
      if (code) return Response.json({ access_token: `access-${code}`, refresh_token: `refresh-${code}`, expires_in: 3600, scope: `${GRAPH_SCOPES} https://www.googleapis.com/auth/drive.readonly` });
      if (url.pathname.endsWith("/me") || url.host === "openidconnect.googleapis.com") {
        const name = `${new Headers(init?.headers).get("authorization")!.replace("Bearer access-", "")}@example.com`;
        return Response.json({ userPrincipalName: name, email: name });
      }
      if (!ran) {
        ran = true;
        await during();
      }
      if (form.get("grant_type") === "refresh_token") return Response.json({ error: "invalid_grant" }, { status: 400 });
      return listing === 200 ? Response.json({ value: [] }) : Response.json({ error: { code: "x", message: "down" } }, { status: listing });
    });
  }

  const signIn = async (code: string) => {
    const { authorizationUrl } = await startIntegrationLogin(access, "int_1", "https://brain.example");
    await finishLogin(access, { state: new URL(authorizationUrl).searchParams.get("state")!, code });
  };

  it.each(["google", "m365"] as const)("keeps a %s login that finished before the provider refused the old one", async (provider) => {
    for (const code of ["a", "b"]) {
      await db().delete(integrations);
      await signedIn(provider, { expiresAt: 0 });
      answers({ during: () => signIn(code) });

      expect((await syncIntegration(access, "int_1")).error).toMatch(/invalid_grant/);

      const row = (await rowOf("int_1"))!;
      expect(row).toMatchObject({ status: "active", lastError: null });
      expect(parseOAuthSecret(await decryptString("test-key", row.secretEnc)).tokens?.refreshToken).toBe(`refresh-${code}`);
    }
  });

  it.each(["google", "m365"] as const)("signs a %s row out when the provider refuses the login it still holds", async (provider) => {
    await signedIn(provider, { expiresAt: 0 });
    answers({ during: async () => undefined });

    await syncIntegration(access, "int_1");

    expect(await rowOf("int_1")).toMatchObject({ status: "signin", lastError: expect.stringMatching(/invalid_grant/) });
  });

  it.each([
    { outcome: "succeeds", listing: 200 },
    { outcome: "fails", listing: 500 },
  ])("leaves the new account's empty cursor and state when the old account's sync $outcome", async ({ listing }) => {
    await signedIn("m365");
    answers({ during: () => signIn("b"), listing });

    await syncIntegration(access, "int_1");

    const row = (await rowOf("int_1"))!;
    expect(row.cursor).toEqual({});
    expect(row).toMatchObject({ status: "active", lastError: null, lastSyncedAt: null, config: { upn: "b@example.com" } });
  });

  it("saves its position when the same account signed in again", async () => {
    await signedIn("m365");
    answers({ during: () => signIn("a") });

    expect((await syncIntegration(access, "int_1")).error).toBeUndefined();

    const row = (await rowOf("int_1"))!;
    expect(row.lastSyncedAt).not.toBeNull();
    expect(Object.keys(row.cursor).sort()).toEqual(["calendar", "chat", "mail"]);
  });
});
