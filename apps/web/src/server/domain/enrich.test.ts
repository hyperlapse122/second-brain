import { describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/ai", () => ({ chat: vi.fn(), maxIterations: vi.fn() }));
vi.mock("../ai/llm.ts", () => ({ fastModel: vi.fn(), hasLlm: () => true }));
vi.mock("../db/client.ts", () => ({ db: vi.fn() }));
vi.mock("../integrations/mail/original.ts", () => ({ readMailOriginal: vi.fn() }));
vi.mock("../tools/sources.ts", () => ({ replaceNoteSources: vi.fn() }));
vi.mock("../tools/toolkit.ts", () => ({ openToolkit: vi.fn() }));
vi.mock("./notes.ts", () => ({ loadNote: vi.fn(), normalizeTags: vi.fn() }));
vi.mock("./vectors.ts", () => ({ searchVectors: vi.fn(), upsertNoteVectors: vi.fn() }));

const { chat } = await import("@tanstack/ai");
const { db } = await import("../db/client.ts");
const { normalizeTags } = await import("./notes.ts");
const { searchVectors, upsertNoteVectors } = await import("./vectors.ts");
const { enrichNote, toSuggestion, trustOf } = await import("./enrich.ts");

const options = [
  { id: "pj_imap", kind: "project" as const, name: "imap-mcp" },
  { id: "ar_home", kind: "area" as const, name: "집 네트워크" },
];
const none = { containerId: null, newContainer: null };
const proposal = { kind: "project" as const, name: "  second-brain 메일 연동 ", description: " M365 메일 연동 작업 ", outcome: " 배포 완료 " };

describe("toSuggestion", () => {
  it("suggests the listed container the model chose", () => {
    expect(toSuggestion({ ...none, containerId: "ar_home" }, options)).toEqual({ type: "existing", containerId: "ar_home" });
  });

  it("drops a container id that is not listed", () => {
    expect(toSuggestion({ ...none, containerId: "pj_gone" }, options)).toBeNull();
  });

  it("suggests nothing when the model proposes nothing", () => {
    expect(toSuggestion(none, options)).toBeNull();
  });

  it("proposes a new container, trimmed", () => {
    expect(toSuggestion({ ...none, newContainer: proposal }, options)).toEqual({
      type: "new",
      container: { kind: "project", name: "second-brain 메일 연동", description: "M365 메일 연동 작업", outcome: "배포 완료" },
    });
  });

  it("drops a project outcome from an area", () => {
    expect(toSuggestion({ ...none, newContainer: { ...proposal, kind: "area" } }, options)).toMatchObject({
      type: "new",
      container: { kind: "area", outcome: "" },
    });
  });

  it("points at the listed container instead of proposing a same-named twin", () => {
    expect(toSuggestion({ ...none, newContainer: { ...proposal, name: " IMAP-MCP " } }, options)).toEqual({
      type: "existing",
      containerId: "pj_imap",
    });
  });

  it("still proposes a new container when only another kind has that name", () => {
    expect(toSuggestion({ ...none, newContainer: { ...proposal, kind: "area", name: "imap-mcp" } }, options)).toMatchObject({ type: "new" });
  });

  it("suggests nothing for a blank name", () => {
    expect(toSuggestion({ ...none, newContainer: { ...proposal, name: "   " } }, options)).toBeNull();
  });
});

describe("enrichNote tag instructions", () => {
  const ONE_SCRIPT_RULE =
    "Each tag uses one script. Never mix alphabets inside a tag, such as Latin with Cyrillic or Greek letters; the one exception is a Hangul and Latin compound such as m365연동. Write a tag in the note's own language, or in plain English for a technical term or product name. Never transliterate a tag into another alphabet, and never add a second spelling of an existing tag.";

  it("states the one-script rule in the prompt and in the tags field", async () => {
    const note = {
      id: "n_1",
      workspaceId: "ws_1",
      source: "review",
      title: "원격판독",
      content: "원격판독 요구사항",
      externalUrl: null,
      tags: ["telerad"],
      kind: "note",
      containerId: "pj_1",
      dueAt: null,
      summary: "",
      deletedAt: null,
      enrichState: "pending",
      enrichAttempts: 0,
      version: 1,
    };
    // Every query builder call chains; awaiting a query yields no rows, and `.get()` yields the note.
    const query = (): unknown =>
      new Proxy(() => {}, {
        get: (_, key) =>
          key === "then" ? (resolve: (rows: unknown[]) => void) => resolve([]) : key === "get" ? async () => note : query,
        apply: query,
      });
    vi.mocked(db).mockImplementation(query as never);
    vi.mocked(normalizeTags).mockImplementation((tags) => [...(tags ?? [])]);
    vi.mocked(upsertNoteVectors).mockResolvedValue({ first: [0], count: 1 } as never);
    vi.mocked(searchVectors).mockResolvedValue([]);
    vi.mocked(chat).mockResolvedValue({
      title: "",
      kind: "note",
      tags: ["telerad"],
      dueAt: null,
      containerId: null,
      newContainer: null,
      summary: "",
      highlights: [],
    } as never);

    await enrichNote("n_1");

    const request = vi.mocked(chat).mock.calls[0]![0] as unknown as {
      messages: Array<{ content: string }>;
      outputSchema: { shape: { tags: { meta(): { description?: string } | undefined } } };
    };
    expect(request.messages[0]!.content).toContain(`Tags: ${ONE_SCRIPT_RULE}`);
    expect(request.outputSchema.shape.tags.meta()?.description).toBe(`Two to five lowercase topical tags without '#'. ${ONE_SCRIPT_RULE}`);
  });
});

describe("trustOf", () => {
  it("gives every mirrored note, Teams chats included, no tools, since other people wrote it", () => {
    for (const source of ["m365", "teams", "imap", "notion", "ical", "email", "review"]) expect(trustOf({ source })).toBe("untrusted");
  });

  it("trusts the owner's dashboard capture and gives an agent's note web pages only", () => {
    expect(trustOf({ source: "web" })).toBe("owner");
    expect(trustOf({ source: "mcp" })).toBe("delegated");
  });
});
