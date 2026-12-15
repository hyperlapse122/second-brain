import { beforeEach, describe, expect, it, vi } from "vitest";
import { integrationItems } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";

const database = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../db/client.ts", () => ({ db: () => database.current }));

const { Mirror } = await import("./mirror.ts");

let store: ReturnType<typeof testDb>;
const ROW = { id: "int_1", provider: "google", workspaceId: "ws_1", containerId: null } as const;
const ids = (n: number, prefix = "file") => Array.from({ length: n }, (_, i) => `${prefix}-${String(i).padStart(4, "0")}`);

/** Items mirrored under `integrationId`, as earlier syncs would have left them. */
async function seed(externalIds: string[], { integrationId = ROW.id, version = "v1", checkedAt = 1_000 }: { integrationId?: string; version?: string | ((id: string) => string); checkedAt?: number | ((i: number) => number) } = {}) {
  for (const [i, externalId] of externalIds.entries()) {
    await store.db.insert(integrationItems).values({
      integrationId,
      externalId,
      noteId: `note-${integrationId}-${externalId}`,
      version: typeof version === "function" ? version(externalId) : version,
      checkedAt: typeof checkedAt === "function" ? checkedAt(i) : checkedAt,
    });
  }
}

beforeEach(() => {
  store = testDb();
  database.current = store.db;
});

describe("a Drive mirror's page-at-a-time queries on the real schema", () => {
  it("reads and touches more ids than one statement may bind, and only for its own integration", async () => {
    const mine = ids(250);
    await seed(mine);
    await seed(ids(5), { integrationId: "int_other", version: "other" });
    const mirror = new Mirror(ROW);

    const versions = await mirror.versions([...mine, "missing-0001"]);
    expect(versions.size).toBe(250);
    expect(new Set(versions.values())).toEqual(new Set(["v1"]));

    await mirror.touch(mine, 5_000);
    expect(await mirror.unseenSince(5_000, 10)).toEqual([]);
    expect(await new Mirror({ ...ROW, id: "int_other" }).unseenSince(5_000, 10)).toHaveLength(5);
  });

  it("finds failed reads by version prefix, least recently checked first, up to the limit, and nothing else", async () => {
    await seed(["ok-1", "ok-2"], { version: "2026-12-01T00:00:00Z|Doc" });
    await seed(["failed-old", "failed-new", "failed-mid"], { version: (id) => `failed:1:${id}`, checkedAt: (i) => [100, 300, 200][i]! });
    await seed(["failed-elsewhere"], { integrationId: "int_other", version: "failed:1:x" });

    const found = await new Mirror(ROW).versionsStartingWith("failed:", 2);

    expect([...found.keys()]).toEqual(["failed-old", "failed-mid"]);
    expect(found.get("failed-old")).toBe("failed:1:failed-old");
  });

  it("records a new version without touching the note and counts it as seen", async () => {
    await seed(["file-0001"], { version: "failed:1:v2", checkedAt: 100 });
    const mirror = new Mirror(ROW);

    await mirror.setVersion("file-0001", "failed:2:v2", 900);

    expect((await mirror.versions(["file-0001"])).get("file-0001")).toBe("failed:2:v2");
    expect(await mirror.unseenSince(900, 10)).toEqual([]);
  });
});
