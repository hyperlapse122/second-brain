import { describe, expect, it, vi } from "vitest";

vi.mock("../ai/llm.ts", () => ({ fastModel: vi.fn(), hasLlm: () => true }));
vi.mock("../db/client.ts", () => ({ db: vi.fn() }));
vi.mock("./notes.ts", () => ({ loadNote: vi.fn(), moveNote: vi.fn(), trashNote: vi.fn() }));
vi.mock("./organize.ts", () => ({ ensureContainer: vi.fn() }));

const { toPlan } = await import("./instruct.ts");

const options = [
  { id: "pj_imap", kind: "project" as const, name: "imap-mcp" },
  { id: "ar_home", kind: "area" as const, name: "집 네트워크" },
];
const blank = { action: "unclear" as const, containerId: null, newContainer: null, reply: "" };
const newProject = { kind: "project" as const, name: "  second-brain 메일 연동 ", description: "M365 메일 연동 작업", outcome: "배포 완료" };

describe("toPlan", () => {
  it("files into a listed container the model named", () => {
    expect(toPlan({ ...blank, action: "move", containerId: "ar_home" }, options)).toEqual({ action: "move", container: options[1] });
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
    expect(plan).toEqual({ action: "move", container: options[0] });
  });

  it("asks again when the model's answer does not hold together", () => {
    expect(toPlan({ ...blank, action: "move", containerId: "pj_gone" }, options)).toMatchObject({ action: "unclear" });
    expect(toPlan({ ...blank, action: "create", newContainer: { ...newProject, name: "  " } }, options)).toMatchObject({ action: "unclear" });
    expect(toPlan({ ...blank, reply: "어느 프로젝트인가요?" }, options)).toEqual({ action: "unclear", reply: "어느 프로젝트인가요?" });
  });

  it("trashes when told to", () => {
    expect(toPlan({ ...blank, action: "trash" }, options)).toEqual({ action: "trash" });
  });
});
