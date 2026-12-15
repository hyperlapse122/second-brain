import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Access } from "./access.ts";

const loadNote = vi.hoisted(() => vi.fn());
const reader = vi.hoisted(() => ({ isDriveUrl: vi.fn(), readLinkedDriveFile: vi.fn() }));

const readNoteOriginal = vi.hoisted(() => vi.fn());

vi.mock("./notes.ts", () => ({ loadNote }));
vi.mock("./mail-original.ts", () => ({ readNoteOriginal }));
vi.mock("../integrations/m365-files.ts", () => reader);

const { readNoteLinkedFile, MAX_LINKED_FILE_CHARS, LINKED_FILE_NOTICE } = await import("./linked-file.ts");

const access: Access = { actor: "owner", channel: "web", client: "ask", workspaces: "all", defaultWorkspaceId: "ws_1", canWrite: false };
const LINK = "https://contoso.sharepoint.com/:w:/s/team/Eabc";

beforeEach(() => {
  vi.clearAllMocks();
  reader.isDriveUrl.mockReturnValue(true);
});

describe("readNoteLinkedFile", () => {
  it("refuses a URL the note does not hold, without touching Microsoft 365", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: "no links here", externalUrl: null });
    const read = await readNoteLinkedFile(access, "n_1", LINK);
    expect(read.found).toBe(false);
    expect(reader.readLinkedDriveFile).not.toHaveBeenCalled();
  });

  it("refuses a note no integration made, even when it holds the link", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "mcp", content: LINK, externalUrl: null });
    expect((await readNoteLinkedFile(access, "n_1", LINK)).found).toBe(false);
    expect(reader.readLinkedDriveFile).not.toHaveBeenCalled();
  });

  it("does not accept a prefix of a longer link in the note", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: `${LINK}/more/path`, externalUrl: null });
    expect((await readNoteLinkedFile(access, "n_1", LINK)).found).toBe(false);
    expect(reader.readLinkedDriveFile).not.toHaveBeenCalled();
  });

  it("finds a link behind sentence punctuation or in another URL encoding", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: "(see https://contoso.sharepoint.com/sites/a%20b/f.docx).", externalUrl: null });
    reader.readLinkedDriveFile.mockResolvedValue({ state: "found", name: "f.docx", text: "F" });
    expect((await readNoteLinkedFile(access, "n_1", "https://contoso.sharepoint.com/sites/a b/f.docx")).found).toBe(true);
  });

  it("passes Graph the link as the note wrote it, without the punctuation the caller copied", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: `open ${LINK} now`, externalUrl: null });
    reader.readLinkedDriveFile.mockResolvedValue({ state: "found", name: "f.docx", text: "F" });
    const read = await readNoteLinkedFile(access, "n_1", `${LINK}).`);
    expect(reader.readLinkedDriveFile).toHaveBeenCalledWith("ws_1", LINK);
    expect(read.found && read.url).toBe(LINK);
  });

  it("reads a file a Teams transcript shares as `[첨부: name (url)]`", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: `09:00 Ann: 계획서 [첨부: plan.docx (${LINK})]`, externalUrl: null });
    reader.readLinkedDriveFile.mockResolvedValue({ state: "found", name: "plan.docx", text: "Plan" });
    const read = await readNoteLinkedFile(access, "n_1", LINK);
    expect(reader.readLinkedDriveFile).toHaveBeenCalledWith("ws_1", LINK);
    expect(read.found && read.url).toBe(LINK);
  });

  it("reads a mail note's original for a link its summary dropped, and only then", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "m365", content: "- 계획서 공유", externalUrl: null });
    readNoteOriginal.mockResolvedValue({ found: true, text: `Plan: <${LINK}>`, url: null });
    reader.readLinkedDriveFile.mockResolvedValue({ state: "found", name: "plan.docx", text: "Plan" });
    expect((await readNoteLinkedFile(access, "n_1", LINK)).found).toBe(true);
    readNoteOriginal.mockClear();
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "m365", content: LINK, externalUrl: null });
    await readNoteLinkedFile(access, "n_1", LINK);
    expect(readNoteOriginal).not.toHaveBeenCalled();
  });

  it("refuses a link the mail's original does not hold either, and never reads a Teams note's original", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "m365", content: "x", externalUrl: null });
    readNoteOriginal.mockResolvedValue({ found: false, message: "gone" });
    expect((await readNoteLinkedFile(access, "n_1", LINK)).found).toBe(false);
    readNoteOriginal.mockClear();
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: "x", externalUrl: null });
    expect((await readNoteLinkedFile(access, "n_1", LINK)).found).toBe(false);
    expect(readNoteOriginal).not.toHaveBeenCalled();
  });

  it("reads a URL found in the note's content, in the note's workspace", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_work", source: "teams", content: `see ${LINK} for the plan`, externalUrl: null });
    reader.readLinkedDriveFile.mockResolvedValue({ state: "found", name: "plan.docx", text: "Plan" });
    expect(await readNoteLinkedFile(access, "n_1", LINK)).toEqual({ found: true, name: "plan.docx", text: "Plan", url: LINK, notice: LINKED_FILE_NOTICE });
    expect(reader.readLinkedDriveFile).toHaveBeenCalledWith("ws_work", LINK);
  });

  it("reads a URL that is the note's source link", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: "x", externalUrl: LINK });
    reader.readLinkedDriveFile.mockResolvedValue({ state: "found", name: "a.txt", text: "A" });
    expect((await readNoteLinkedFile(access, "n_1", LINK)).found).toBe(true);
  });

  it("refuses a link that is not OneDrive or SharePoint even when the note holds it", async () => {
    const other = "https://evil.example/file";
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: other, externalUrl: null });
    reader.isDriveUrl.mockReturnValue(false);
    expect((await readNoteLinkedFile(access, "n_1", other)).found).toBe(false);
    expect(reader.readLinkedDriveFile).not.toHaveBeenCalled();
  });

  it("reports why a file is unavailable, and a Graph failure, as a message", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: LINK, externalUrl: null });
    reader.readLinkedDriveFile.mockResolvedValueOnce({ state: "unavailable", reason: "the link is a folder, not a file" });
    expect(await readNoteLinkedFile(access, "n_1", LINK)).toEqual({ found: false, message: "The file cannot be read: the link is a folder, not a file." });
    reader.readLinkedDriveFile.mockRejectedValueOnce(new Error("Microsoft Graph answered 403"));
    const failed = await readNoteLinkedFile(access, "n_1", LINK);
    expect(failed.found).toBe(false);
  });

  it("truncates a very long file", async () => {
    loadNote.mockResolvedValue({ workspaceId: "ws_1", source: "teams", content: LINK, externalUrl: null });
    reader.readLinkedDriveFile.mockResolvedValue({ state: "found", name: "big.txt", text: "a".repeat(MAX_LINKED_FILE_CHARS + 50) });
    const read = await readNoteLinkedFile(access, "n_1", LINK);
    expect(read.found && read.text).toBe(`${"a".repeat(MAX_LINKED_FILE_CHARS)}\n\n[truncated]`);
  });
});
