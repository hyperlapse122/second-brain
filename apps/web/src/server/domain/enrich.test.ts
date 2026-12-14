import { describe, expect, it, vi } from "vitest";

vi.mock("../ai/llm.ts", () => ({ fastModel: vi.fn(), hasLlm: () => true }));
vi.mock("../db/client.ts", () => ({ db: vi.fn() }));
vi.mock("../integrations/mail/original.ts", () => ({ readMailOriginal: vi.fn() }));
vi.mock("../tools/sources.ts", () => ({ replaceNoteSources: vi.fn() }));
vi.mock("../tools/toolkit.ts", () => ({ openToolkit: vi.fn() }));
vi.mock("./notes.ts", () => ({ loadNote: vi.fn(), normalizeTags: vi.fn() }));
vi.mock("./vectors.ts", () => ({ searchVectors: vi.fn(), upsertNoteVectors: vi.fn() }));

const { toSuggestion } = await import("./enrich.ts");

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
