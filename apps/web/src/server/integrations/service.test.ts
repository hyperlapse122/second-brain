import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { ownerAccess } from "../domain/access.ts";
import { integrations, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";

const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "test-key" } }));
vi.mock("../db/client.ts", () => ({ db: () => database.current }));

const { updateIntegration } = await import("./service.ts");

const access = ownerAccess("web");
let store: ReturnType<typeof testDb>;
const db = () => store.db;
const rowOf = (id: string) => db().select().from(integrations).where(eq(integrations.id, id)).get();

beforeEach(async () => {
  store = testDb();
  database.current = store.db;
  await db().insert(workspaces).values({ id: "ws_1", slug: "w", name: "W" });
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
});
