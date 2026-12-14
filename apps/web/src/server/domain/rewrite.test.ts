import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/ai", () => ({ chat: vi.fn() }));
vi.mock("../db/client.ts", () => ({ db: vi.fn() }));
vi.mock("../ai/llm.ts", () => ({ fastModel: vi.fn(), hasLlm: () => true }));
vi.mock("./notes.ts", () => ({ loadNote: vi.fn(), updateNote: vi.fn() }));

const { reconcileNote } = await import("./rewrite.ts");
const { loadNote, updateNote } = await import("./notes.ts");
const { chat } = await import("@tanstack/ai");

const owner = { canWrite: true, workspaces: "all" } as never;
const note = {
  id: "nt_1",
  version: 7,
  deletedAt: null,
  title: "결제·정산",
  summary: "12/8 2차 미팅.",
  highlights: ["토스페이먼츠 담당자 지정"],
  content: "12/8 경영기획·영업팀과 2차 미팅.",
};

describe("reconcileNote", () => {
  it("saves only the fields the model changed, guarded by the version it read", async () => {
    vi.mocked(loadNote).mockResolvedValue(note as never);
    vi.mocked(chat).mockResolvedValue({ title: "", summary: "12/8 2차 미팅, ERP 항목 확정.", highlights: [], content: "12/8 2차 미팅. ERP 항목 확정." } as never);
    vi.mocked(updateNote).mockResolvedValue({ ...note, version: 8 } as never);

    const result = await reconcileNote(owner, "nt_1", "  ERP 항목 확정됨 ");

    expect(result.changed).toBe(true);
    expect(updateNote).toHaveBeenCalledWith(owner, "nt_1", { summary: "12/8 2차 미팅, ERP 항목 확정.", content: "12/8 2차 미팅. ERP 항목 확정." }, 7);
    const prompt = JSON.stringify(vi.mocked(chat).mock.calls[0]![0].messages);
    expect(prompt).toContain("<instruction>ERP 항목 확정됨</instruction>");
    expect(prompt).toContain(note.content);
  });

  it("writes nothing when the model returns the note as it was", async () => {
    vi.mocked(updateNote).mockClear();
    vi.mocked(loadNote).mockResolvedValue(note as never);
    vi.mocked(chat).mockResolvedValue({ title: note.title, summary: null, highlights: note.highlights, content: null } as never);
    expect(await reconcileNote(owner, "nt_1", "그대로")).toEqual({ note, changed: false });
    expect(updateNote).not.toHaveBeenCalled();
  });

  it("refuses a trashed note before calling the model", async () => {
    vi.mocked(chat).mockClear();
    vi.mocked(loadNote).mockResolvedValue({ ...note, deletedAt: 1 } as never);
    await expect(reconcileNote(owner, "nt_1", "추가")).rejects.toThrow(/trash/);
    expect(chat).not.toHaveBeenCalled();
  });

  it("refuses an empty instruction", async () => {
    await expect(reconcileNote(owner, "nt_1", "   ")).rejects.toThrow(/empty/);
  });
});
