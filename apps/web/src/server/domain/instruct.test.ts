import { describe, expect, it, vi } from "vitest";

vi.mock("../ai/llm.ts", () => ({ fastModel: vi.fn(), hasLlm: () => true }));
vi.mock("../db/client.ts", () => ({ db: vi.fn() }));
vi.mock("./notes.ts", () => ({ loadNote: vi.fn(), moveNote: vi.fn(), trashNote: vi.fn() }));
vi.mock("./organize.ts", () => ({ ensureContainer: vi.fn(), updateContainer: vi.fn() }));

const { toPlan, instructNote } = await import("./instruct.ts");
const { loadNote } = await import("./notes.ts");
const { ensureContainer } = await import("./organize.ts");
const { fastModel } = await import("../ai/llm.ts");

const options = [
  { id: "pj_imap", kind: "project" as const, name: "imap-mcp", description: "", outcome: "" },
  { id: "ar_home", kind: "area" as const, name: "집 네트워크", description: "공유기와 NAS", outcome: "" },
  { id: "pj_g2", kind: "project" as const, name: "Even G2 구매 검토", description: "스마트 안경 Even G2를 살지 검토한다", outcome: "구매 여부 결정" },
];
const ref = ({ id, name, kind }: (typeof options)[number]) => ({ id, name, kind });
const blank = { action: "unclear" as const, containerId: null, newContainer: null, update: null, reply: "" };
const newProject = { kind: "project" as const, name: "  second-brain 메일 연동 ", description: "M365 메일 연동 작업", outcome: "배포 완료" };

describe("toPlan", () => {
  it("files into a listed container the model named", () => {
    expect(toPlan({ ...blank, action: "move", containerId: "ar_home" }, options)).toEqual({ action: "move", container: ref(options[1]!), update: null });
  });

  it("creates the container the owner described, trimmed", () => {
    expect(toPlan({ ...blank, action: "create", newContainer: newProject }, options)).toEqual({
      action: "create",
      container: { kind: "project", name: "second-brain 메일 연동", description: "M365 메일 연동 작업", outcome: "배포 완료" },
    });
  });

  it("drops a project outcome from an area", () => {
    const plan = toPlan({ ...blank, action: "create", newContainer: { ...newProject, kind: "area" } }, options);
    expect(plan).toMatchObject({ action: "create", container: { kind: "area", outcome: "" } });
  });

  it("files into an existing container instead of creating a same-named twin", () => {
    const plan = toPlan({ ...blank, action: "create", newContainer: { ...newProject, name: "IMAP-MCP" } }, options);
    expect(plan).toEqual({ action: "move", container: ref(options[0]!), update: null });
  });

  it("asks again when the model's answer does not hold together", () => {
    expect(toPlan({ ...blank, action: "move", containerId: "pj_gone" }, options)).toMatchObject({ action: "unclear" });
    expect(toPlan({ ...blank, action: "create", newContainer: { ...newProject, name: "  " } }, options)).toMatchObject({ action: "unclear" });
    expect(toPlan({ ...blank, reply: "어느 프로젝트인가요?" }, options)).toEqual({ action: "unclear", reply: "어느 프로젝트인가요?" });
  });

  it("trashes when told to", () => {
    expect(toPlan({ ...blank, action: "trash" }, options)).toEqual({ action: "trash" });
  });

  it("rewrites the definition of the container it files into, keeping what it was for undo", () => {
    const update = { name: " Even G2 구매 완료 ", description: "스마트 안경 Even G2를 샀다", outcome: null };
    expect(toPlan({ ...blank, action: "move", containerId: "pj_g2", update }, options)).toEqual({
      action: "move",
      container: ref(options[2]!),
      update: {
        patch: { name: "Even G2 구매 완료", description: "스마트 안경 Even G2를 샀다" },
        previous: { name: "Even G2 구매 검토", description: "스마트 안경 Even G2를 살지 검토한다" },
      },
    });
  });

  it("updates nothing when the model keeps every field or echoes the listed definition", () => {
    const keep = { name: null, description: null, outcome: null };
    const echo = { name: "Even G2 구매 검토", description: "스마트 안경 Even G2를 살지 검토한다", outcome: "구매 여부 결정" };
    expect(toPlan({ ...blank, action: "move", containerId: "pj_g2", update: keep }, options)).toMatchObject({ update: null });
    expect(toPlan({ ...blank, action: "move", containerId: "pj_g2", update: echo }, options)).toMatchObject({ update: null });
  });

  it("never rewrites a description the model saw cut short", () => {
    const long = { ...options[2]!, description: `첫 줄\n${"가".repeat(600)}` };
    const shown = long.description.slice(0, 300);
    const plan = toPlan({ ...blank, action: "move", containerId: "pj_g2", update: { name: "Even G2 구매 완료", description: `${shown} 구매 완료`, outcome: null } }, [long]);
    expect(plan).toEqual({
      action: "move",
      container: ref(long),
      update: { patch: { name: "Even G2 구매 완료" }, previous: { name: "Even G2 구매 검토" } },
    });
  });

  it("never clears a field when the model answers with a blank", () => {
    const plan = toPlan({ ...blank, action: "move", containerId: "pj_g2", update: { name: "Even G2 구매 완료", description: " ", outcome: "" } }, options);
    expect(plan).toMatchObject({ update: { patch: { name: "Even G2 구매 완료" } } });
    expect(plan.action === "move" && Object.keys(plan.update!.patch)).toEqual(["name"]);
  });

  it("keeps the name when the model blanks it, and never gives an area an outcome", () => {
    const plan = toPlan({ ...blank, action: "move", containerId: "ar_home", update: { name: " ", description: "공유기, NAS, 메시 Wi-Fi", outcome: "완료" } }, options);
    expect(plan).toMatchObject({ update: { patch: { description: "공유기, NAS, 메시 Wi-Fi" } } });
  });
});

describe("instructNote", () => {
  it("refuses a note in the trash before planning, so no container is made", async () => {
    vi.mocked(loadNote).mockResolvedValue({ id: "nt_1", workspaceId: "ws_1", deletedAt: 1 } as never);
    await expect(instructNote({ canWrite: true, workspaces: "all" } as never, "nt_1", "이건 새 프로젝트 X야")).rejects.toThrow(/trash/);
    expect(fastModel).not.toHaveBeenCalled();
    expect(ensureContainer).not.toHaveBeenCalled();
  });
});
