import { describe, expect, it } from "vitest";
import { handover, notesOnTop } from "./handover";

describe("handover", () => {
  it("moves a pushed note beside the list when the screen grows", () => {
    expect(handover({ wide: true, lastWide: false, screen: { kind: "note", id: "n1", notesOnTop: 2 } })).toEqual({ select: "n1", dismiss: 2 });
  });

  it("does the same for a note opened while already wide", () => {
    expect(handover({ wide: true, lastWide: null, screen: { kind: "note", id: "n1", notesOnTop: 1 } })).toEqual({ select: "n1", dismiss: 1 });
  });

  it("pushes the selected note when the screen shrinks", () => {
    expect(handover({ wide: false, lastWide: true, screen: { kind: "list", selected: "n1" } })).toEqual({ push: "n1" });
  });

  it("does not push again after the owner went back, or when nothing is selected", () => {
    expect(handover({ wide: false, lastWide: false, screen: { kind: "list", selected: "n1" } })).toEqual({});
    expect(handover({ wide: false, lastWide: true, screen: { kind: "list", selected: null } })).toEqual({});
    expect(handover({ wide: false, lastWide: null, screen: { kind: "note", id: "n1", notesOnTop: 1 } })).toEqual({});
  });

  it("counts the note screens on top", () => {
    const routes = ["index", "note/[id]", "list/[container]", "note/[id]", "note/[id]"].map((name) => ({ name }));
    expect(notesOnTop(routes, "note/[id]")).toBe(2);
    expect(notesOnTop(routes.slice(0, 1), "note/[id]")).toBe(0);
  });
});
