import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "./access.ts";

const notes = vi.hoisted(() => ({
  updateNote: vi.fn(),
  transitionNote: vi.fn(),
  captureNote: vi.fn(),
  loadNote: vi.fn(),
  getNoteDetail: vi.fn(),
}));
const links = vi.hoisted(() => ({ linkNotes: vi.fn() }));

vi.mock("./notes.ts", () => ({ MAX_CONTENT_CHARS: 100_000, ...notes }));
vi.mock("./links.ts", () => links);
vi.mock("./recall.ts", () => ({ recall: vi.fn() }));

const { askTools } = await import("./ask-tools.ts");
const { recall } = await import("./recall.ts");

const owner: Access = { actor: "owner", channel: "web", client: "ask", workspaces: "all", defaultWorkspaceId: "ws_personal", canWrite: true };
const readOnly: Access = { ...owner, actor: "mcp:x", channel: "mcp", canWrite: false };

/** Runs a tool the way chat() does once the owner approved it. */
function run(name: string, args: Record<string, unknown>, workspace?: string) {
  const found = askTools(owner, { write: true, workspace }).find((t) => t.name === name);
  if (!found?.execute) throw new Error(`no tool ${name}`);
  return (found.execute as (input: unknown) => Promise<unknown>)(args);
}

beforeEach(() => vi.clearAllMocks());

describe("askTools", () => {
  it("gives write tools, each behind approval, only to a caller that may write", () => {
    const names = (access: Access, write: boolean) => askTools(access, { write }).map((t) => t.name);
    expect(names(owner, true)).toEqual(["recall", "get_note", "read_original_mail", "read_linked_file", "update_note", "deprecate_note", "capture_note"]);
    expect(names(readOnly, true)).toEqual(["recall", "get_note", "read_original_mail", "read_linked_file"]);
    expect(names(owner, false)).toEqual(["recall", "get_note", "read_original_mail", "read_linked_file"]);
    const writes = askTools(owner, { write: true }).filter((t) => !["recall", "get_note", "read_original_mail", "read_linked_file"].includes(t.name));
    expect(writes.every((t) => t.needsApproval)).toBe(true);
  });

  describe("recall", () => {
    beforeEach(() => vi.mocked(recall).mockResolvedValue({ hits: [], semantic: true }));

    it("narrows the search to a mentioned container and workspace", async () => {
      await run("recall", { query: "결정", container: "pj_web", workspace: "work" });
      expect(recall).toHaveBeenCalledWith(owner, { query: "결정", workspace: "work", container: "pj_web", limit: 8 });
    });

    it("keeps the page's workspace scope over a mentioned workspace", async () => {
      await run("recall", { query: "결정", workspace: "personal" }, "work");
      expect(recall).toHaveBeenCalledWith(owner, expect.objectContaining({ workspace: "work" }));
    });

    it("searches as before when nothing was mentioned", async () => {
      await run("recall", { query: "결정" });
      expect(recall).toHaveBeenCalledWith(owner, { query: "결정", workspace: undefined, container: undefined, limit: 8 });
    });
  });

  it("update_note passes the version the model read, so a stale proposal conflicts", async () => {
    notes.updateNote.mockResolvedValue({ id: "n_1", title: "VPN", version: 4 });
    const result = await run("update_note", {
      id: "n_1",
      expectedVersion: 3,
      content: "회사 VPN은 WireGuard를 쓴다",
      reason: "VPN이 바뀜",
    });
    expect(notes.updateNote).toHaveBeenCalledWith(owner, "n_1", { title: undefined, content: "회사 VPN은 WireGuard를 쓴다", tags: undefined }, 3);
    expect(result).toEqual({ id: "n_1", title: "VPN", version: 4 });
  });

  it("capture_note with supersedes lands beside the stale note, links it, and deprecates it", async () => {
    notes.loadNote.mockResolvedValue({ id: "n_old", kind: "fact", workspaceId: "ws_work", containerId: null });
    notes.captureNote.mockResolvedValue({ id: "n_new", title: "VPN" });
    await run("capture_note", { content: "WireGuard", supersedes: "n_old", reason: "교체" });
    expect(notes.captureNote).toHaveBeenCalledWith(owner, expect.objectContaining({ workspace: "ws_work", kind: "fact" }));
    expect(links.linkNotes).toHaveBeenCalledWith(owner, "n_new", "n_old", "supersedes");
    expect(notes.transitionNote).toHaveBeenCalledWith(owner, "n_old", "deprecate");
  });
});
