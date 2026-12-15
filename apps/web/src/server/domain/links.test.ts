import { afterEach, describe, expect, it, vi } from "vitest";
import { links, notes, workspaces } from "../db/schema.ts";
import { testDb } from "../db/test-sqlite.ts";
import type { Access } from "./access.ts";

const state = vi.hoisted(() => ({ db: undefined as unknown }));
vi.mock("../db/client.ts", () => ({ db: () => state.db }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));

const { linkMentionedNotes } = await import("./links.ts");

const owner: Access = { actor: "owner", channel: "web", client: "dashboard", workspaces: "all", defaultWorkspaceId: "ws_a", canWrite: true };

const id = (name: string) => `n_${name.padEnd(22, "0")}`;
const SOURCE = id("source");
const LIVE = id("live");
const TRASHED = id("trashed");
const OTHER = id("other");
const MISSING = id("missing");
const mention = (target: string) => `[제목](/notes/${target})`;

async function seed() {
  const store = testDb();
  state.db = store.db;
  await store.db.insert(workspaces).values([
    { id: "ws_a", slug: "a", name: "A" },
    { id: "ws_b", slug: "b", name: "B" },
  ]);
  const base = { workspaceId: "ws_a", source: "web", title: "t", content: "x", createdAt: 1, updatedAt: 1 } as const;
  await store.db.insert(notes).values([
    { ...base, id: SOURCE },
    { ...base, id: LIVE },
    { ...base, id: TRASHED, deletedAt: 5 },
    { ...base, id: OTHER },
  ]);
  return store.db;
}

const linkedTo = async (db: Awaited<ReturnType<typeof seed>>) => (await db.select().from(links)).map((l) => `${l.targetId}:${l.type}:${l.provenance}`).sort();

afterEach(() => vi.restoreAllMocks());

describe("linkMentionedNotes", () => {
  it("links each mentioned note once, as relates_to", async () => {
    const db = await seed();
    await linkMentionedNotes(owner, SOURCE, `${mention(LIVE)} ${mention(OTHER)} ${mention(LIVE)}`);
    expect(await linkedTo(db)).toEqual([`${LIVE}:relates_to:explicit`, `${OTHER}:relates_to:explicit`].sort());
  });

  it("skips a note in the trash, itself, and what the body already mentioned", async () => {
    const db = await seed();
    await linkMentionedNotes(owner, SOURCE, [mention(TRASHED), mention(SOURCE), mention(LIVE), mention(OTHER)].join(" "), [OTHER]);
    expect(await linkedTo(db)).toEqual([`${LIVE}:relates_to:explicit`]);
  });

  it("does not reject when a link fails, logs it, and still links the rest", async () => {
    const db = await seed();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(linkMentionedNotes(owner, SOURCE, `${mention(MISSING)} ${mention(LIVE)}`)).resolves.toBeUndefined();
    expect(await linkedTo(db)).toEqual([`${LIVE}:relates_to:explicit`]);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0]).toEqual(["mention link failed", SOURCE, MISSING, expect.objectContaining({ code: "not_found" })]);
  });

  it("does not reject when the caller may not write", async () => {
    const db = await seed();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(linkMentionedNotes({ ...owner, canWrite: false }, SOURCE, mention(LIVE))).resolves.toBeUndefined();
    expect(await linkedTo(db)).toEqual([]);
    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("keeps a link the owner already made", async () => {
    const db = await seed();
    await db.insert(links).values({ sourceId: SOURCE, targetId: LIVE, type: "supersedes", provenance: "explicit", weight: 1, note: "내가 만든 것", createdAt: 1 });
    await linkMentionedNotes(owner, SOURCE, mention(LIVE));
    expect(await linkedTo(db)).toEqual([`${LIVE}:supersedes:explicit`, `${LIVE}:relates_to:explicit`].sort());
  });
});
