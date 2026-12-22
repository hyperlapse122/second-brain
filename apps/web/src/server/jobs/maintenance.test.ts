import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ runDreams: vi.fn(), broadcast: vi.fn() }));
vi.mock("cloudflare:workers", () => ({ env: {}, waitUntil: () => undefined }));
vi.mock("../db/client.ts", () => ({ db: vi.fn() }));
vi.mock("../domain/vectors.ts", () => ({ deleteNoteVectors: vi.fn() }));
vi.mock("../domain/review.ts", () => ({ writeWeeklyReview: vi.fn() }));
vi.mock("../domain/dreams/run.ts", () => ({ runDreams: mocks.runDreams }));
vi.mock("../push/send.ts", () => ({ broadcast: mocks.broadcast }));

const { runNightlyDreams } = await import("./maintenance.ts");

beforeEach(() => vi.clearAllMocks());

describe("runNightlyDreams", () => {
  it("pushes once, pointing at the queue, when the night added proposals", async () => {
    mocks.runDreams.mockResolvedValue({ created: 3, applied: 0, judged: 7, failed: 0, more: false });

    expect(await runNightlyDreams()).toEqual({ created: 3, applied: 0, judged: 7, failed: 0, more: false });
    expect(mocks.broadcast).toHaveBeenCalledOnce();
    expect(mocks.broadcast).toHaveBeenCalledWith(expect.objectContaining({ title: "정리 제안 3건", url: "/dreams" }));
  });

  it("counts tags unified on their own apart from the proposals, and tells the owner even when nothing waits", async () => {
    mocks.runDreams.mockResolvedValue({ created: 3, applied: 2, judged: 7, failed: 0, more: false });
    await runNightlyDreams();
    expect(mocks.broadcast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "정리 제안 3건 · 태그 통일 2건" }));

    mocks.runDreams.mockResolvedValue({ created: 0, applied: 2, judged: 0, failed: 0, more: false });
    await runNightlyDreams();
    expect(mocks.broadcast).toHaveBeenLastCalledWith(expect.objectContaining({ title: "태그 통일 2건", url: "/dreams" }));
  });

  it("stays quiet when the night found nothing new", async () => {
    mocks.runDreams.mockResolvedValue({ created: 0, applied: 0, judged: 4, failed: 0, more: false });

    await runNightlyDreams();
    expect(mocks.broadcast).not.toHaveBeenCalled();
  });
});
