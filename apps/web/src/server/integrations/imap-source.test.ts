import { describe, expect, it, vi } from "vitest";
import { ImapSession, type Reply } from "./imap-protocol.ts";

vi.mock("cloudflare:sockets", () => ({ connect: vi.fn() }));
vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));

const { ImapMailSource, imapWebLink } = await import("./imap.ts");

const ok = (untagged: string[] = []): Reply => ({ status: "OK", text: "OK", untagged: untagged.map((text) => ({ text, literals: [] })) });
const no: Reply = { status: "NO", text: "NO", untagged: [] };

interface Box {
  validity: number;
  flags?: string;
  /** UID → Message-ID. */
  mails: Record<number, string>;
}

/** A real `ImapSession` whose server is these mailboxes. Commands the server does not know fail the test. */
function server(boxes: Record<string, Box>, { listFails = false, literalName = false } = {}) {
  let open = "";
  const commands: string[] = [];
  const answer = (command: string): Reply => {
    const examine = /^EXAMINE "(.+)"$/.exec(command);
    if (examine) {
      const box = boxes[examine[1]!];
      if (!box) return no;
      open = examine[1]!;
      return ok([`* OK [UIDVALIDITY ${box.validity}] UIDs valid`]);
    }
    if (command === 'LIST "" "*"') {
      if (listFails) return no;
      const lines = Object.entries(boxes).map(([name, b]) => `* LIST (${b.flags ?? "\\HasNoChildren"}) "/" "${name}"`);
      return ok(literalName ? [...lines, '* LIST (\\HasNoChildren) "/" {9}'] : lines);
    }
    const mails = boxes[open]!.mails;
    const byUid = /^UID SEARCH UID (\d+) UNDELETED$/.exec(command);
    if (byUid) return ok([`* SEARCH${mails[Number(byUid[1])] !== undefined ? ` ${byUid[1]}` : ""}`]);
    const byId = /^UID SEARCH HEADER Message-ID "(.+)" UNDELETED$/.exec(command);
    if (byId) return ok([`* SEARCH ${Object.keys(mails).filter((uid) => mails[Number(uid)] === byId[1]).join(" ")}`.trimEnd()]);
    const fetch = /^UID FETCH (\d+) /.exec(command);
    if (fetch) {
      const id = mails[Number(fetch[1])];
      if (id === undefined) return ok();
      return { status: "OK", text: "OK", untagged: [{ text: `* 1 FETCH (UID ${fetch[1]} BODY[] {0}`, literals: [new TextEncoder().encode(`Message-ID: ${id}\r\nSubject: s\r\n\r\nbody of ${id}`)] }] };
    }
    throw new Error(`unexpected ${command}`);
  };
  const session = new ImapSession({ read: async () => undefined, write: async () => undefined, close: async () => undefined });
  session.command = async (command: string) => {
    commands.push(command);
    return answer(command);
  };
  return { session, commands };
}

const config = { host: "imap.gmail.com", port: 993, username: "me", mail: { attachments: true } } as never;
const open = (s: ReturnType<typeof server>) => new ImapMailSource(s.session, config);
const at = (mailbox: string, uidValidity: number, uid: number) => ({ mailbox, uidValidity, uid });

describe("ImapMailSource.locate", () => {
  const boxes = (): Record<string, Box> => ({
    INBOX: { validity: 7, mails: { 3: "<a@x>" } },
    Projects: { validity: 5, mails: { 12: "<moved@x>" } },
    Trash: { validity: 2, flags: "\\Trash", mails: { 5: "<trashed@x>" } },
    "[Gmail]/Spam": { validity: 4, mails: { 6: "<spam@x>" } },
  });

  it("finds a mail at its stored place with one search", async () => {
    const s = server(boxes());
    expect(await open(s).locate({ externalId: "<a@x>", locator: at("INBOX", 7, 3) })).toMatchObject({ state: "present", at: { locator: at("INBOX", 7, 3) } });
    expect(s.commands).not.toContain('LIST "" "*"');
  });

  it("follows a mail the owner filed into an ordinary folder, and calls one only in trash or spam gone", async () => {
    const source = open(server(boxes()));
    expect(await source.locate({ externalId: "<moved@x>", locator: at("INBOX", 7, 4) })).toMatchObject({ state: "present", at: { locator: at("Projects", 5, 12) } });
    expect(await source.locate({ externalId: "<trashed@x>", locator: at("INBOX", 7, 5) })).toEqual({ state: "gone" });
    expect(await source.locate({ externalId: "<spam@x>", locator: null })).toEqual({ state: "gone" });
    expect(await source.locate({ externalId: "<nowhere@x>", locator: null })).toEqual({ state: "gone" });
  });

  it("says unknown, never gone, when it could not search everywhere the mail could be", async () => {
    const source = open(server(boxes(), { listFails: true }));
    expect(await source.locate({ externalId: "<moved@x>", locator: at("INBOX", 7, 4) })).toEqual({ state: "unknown" });
  });

  it("says unknown when a folder name came as a literal it could not search", async () => {
    const source = open(server(boxes(), { literalName: true }));
    expect(await source.locate({ externalId: "<nowhere@x>", locator: null })).toEqual({ state: "unknown" });
  });

  it("reads a mail mirrored without a Message-ID from the inbox UID its id names, and cannot call it gone", async () => {
    const source = open(server({ INBOX: { validity: 7, mails: { 3: "" } } }));
    expect(await source.locate({ externalId: "uid:7:3", locator: null })).toMatchObject({ state: "present", at: { locator: at("INBOX", 7, 3) } });
    expect(await source.locate({ externalId: "uid:7:9", locator: null })).toEqual({ state: "unknown" });
    expect(await source.locate({ externalId: "uid:6:3", locator: null })).toEqual({ state: "unknown" });
  });

  it("skips a stored mailbox that no longer exists and looks for the mail elsewhere", async () => {
    const source = open(server(boxes()));
    expect(await source.locate({ externalId: "<a@x>", locator: at("Old folder", 1, 1) })).toMatchObject({ state: "present", at: { locator: at("INBOX", 7, 3) } });
  });
});

describe("ImapMailSource.read", () => {
  it("reads the original at the place locate found, and links Gmail by Message-ID", async () => {
    const source = open(server({ INBOX: { validity: 7, mails: { 3: "<a@x>" } } }));
    const presence = await source.locate({ externalId: "<a@x>", locator: null });
    if (presence.state !== "present") throw new Error("not found");
    expect((await source.read(presence.at))?.text?.trim()).toBe("body of <a@x>");
    expect(presence.at.url).toBe("https://mail.google.com/mail/u/0/#search/rfc822msgid%3Aa%40x");
    expect(imapWebLink("mail.example.com", "<a@x>")).toBeNull();
  });

  it("returns null when the mailbox changed under the stored place", async () => {
    const source = open(server({ INBOX: { validity: 8, mails: { 3: "<a@x>" } } }));
    expect(await source.read({ locator: at("INBOX", 7, 3), url: null })).toBeNull();
  });
});
