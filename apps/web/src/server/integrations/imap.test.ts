import { describe, expect, it, vi } from "vitest";
import type { ImapSession, Reply } from "./imap-protocol.ts";
import { parseList } from "./imap-protocol.ts";

vi.mock("cloudflare:sockets", () => ({ connect: vi.fn() }));
vi.mock("./mail/context.ts", () => ({ mailContext: () => ({}) }));

const { ImapMailSource, imapWebLink } = await import("./imap.ts");

const ok = (untagged: string[] = []): Reply => ({ status: "OK", text: "OK", untagged: untagged.map((text) => ({ text, literals: [] })) });

/** A server with mailboxes of UIDs to Message-IDs. Deleted (flagged \Deleted) UIDs never match UNDELETED. */
function server(boxes: Record<string, { validity: number; mails: Record<number, string> }>) {
  let open = "";
  const session = {
    examine: vi.fn(async (name: string) => {
      if (!boxes[name]) throw new Error(`no mailbox ${name}`);
      open = name;
      return { uidValidity: boxes[name]!.validity };
    }),
    command: vi.fn(async () => ok(['* LIST (\\HasNoChildren) "/" "INBOX"', '* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"', '* LIST (\\Trash) "/" "[Gmail]/Trash"'])),
    expectOk: vi.fn(async (command: string) => {
      const mails = boxes[open]!.mails;
      const byUid = /^UID SEARCH UID (\d+) UNDELETED$/.exec(command);
      if (byUid) return ok([`* SEARCH${mails[Number(byUid[1])] ? ` ${byUid[1]}` : ""}`]);
      const byId = /^UID SEARCH HEADER Message-ID "(.+)" UNDELETED$/.exec(command);
      if (byId) return ok([`* SEARCH ${Object.keys(mails).filter((uid) => mails[Number(uid)] === byId[1]).join(" ")}`.trimEnd()]);
      const fetch = /^UID FETCH (\d+) /.exec(command);
      if (fetch) {
        const id = mails[Number(fetch[1])]!;
        return { status: "OK" as const, text: "OK", untagged: [{ text: `* 1 FETCH (UID ${fetch[1]} BODY[] {0}`, literals: [new TextEncoder().encode(`Message-ID: ${id}\r\nSubject: s\r\n\r\nbody of ${id}`)] }] };
      }
      throw new Error(`unexpected ${command}`);
    }),
    logout: vi.fn(async () => undefined),
  };
  return session;
}

const config = { host: "imap.gmail.com", port: 993, username: "me", mail: { attachments: true } } as never;
const open = (s: ReturnType<typeof server>) => new ImapMailSource(s as unknown as ImapSession, config);

describe("ImapMailSource", () => {
  it("finds a mail at its stored place, then by Message-ID in the archive once it left the inbox", async () => {
    const s = server({ INBOX: { validity: 7, mails: { 3: "<a@x>" } }, "[Gmail]/All Mail": { validity: 9, mails: { 40: "<b@x>" } }, "[Gmail]/Trash": { validity: 2, mails: { 5: "<c@x>" } } });
    const source = open(s);
    const seen = await source.probe([
      { externalId: "<a@x>", locator: { mailbox: "INBOX", uidValidity: 7, uid: 3 } },
      { externalId: "<b@x>", locator: { mailbox: "INBOX", uidValidity: 7, uid: 4 } },
      { externalId: "<c@x>", locator: { mailbox: "INBOX", uidValidity: 7, uid: 5 } },
    ]);
    expect(seen.get("<a@x>")?.locator).toEqual({ mailbox: "INBOX", uidValidity: 7, uid: 3 });
    expect(seen.get("<b@x>")?.locator).toEqual({ mailbox: "[Gmail]/All Mail", uidValidity: 9, uid: 40 });
    // Only in the trash: deleted as far as the brain is concerned.
    expect(seen.get("<c@x>")).toBeNull();
  });

  it("cannot tell a mail without a Message-ID from gone once UIDVALIDITY changed, so it leaves it unchecked", async () => {
    const source = open(server({ INBOX: { validity: 8, mails: {} } }));
    const seen = await source.probe([{ externalId: "uid:7:3", locator: null }]);
    expect(seen.has("uid:7:3")).toBe(false);
  });

  it("reads the original back and links Gmail by Message-ID", async () => {
    const source = open(server({ INBOX: { validity: 7, mails: { 3: "<a@x>" } } }));
    const read = await source.read({ externalId: "<a@x>", locator: null });
    expect(read?.mail.text?.trim()).toBe("body of <a@x>");
    expect(read?.at.url).toBe("https://mail.google.com/mail/u/0/#search/rfc822msgid%3Aa%40x");
    expect(imapWebLink("mail.example.com", "<a@x>")).toBeNull();
  });
});

describe("parseList", () => {
  it("reads quoted and atom names with their flags", () => {
    expect(parseList(ok(['* LIST (\\HasNoChildren \\Archive) "." Archive', '* LIST (\\Noselect) NIL "Odd \\"name\\""', "* LIST () \"/\" {12}"]))).toEqual([
      { name: "Archive", flags: ["\\HasNoChildren", "\\Archive"] },
      { name: 'Odd "name"', flags: ["\\Noselect"] },
    ]);
  });
});
