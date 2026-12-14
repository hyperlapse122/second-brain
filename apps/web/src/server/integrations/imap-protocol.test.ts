import { describe, expect, it } from "vitest";
import { ImapSession, imapDate, parseFetch, parseList, parseSearch, quote, type Reply, type Transport } from "./imap-protocol.ts";

const enc = new TextEncoder();

function fakeServer(script: Array<string | Uint8Array>) {
  const sent: string[] = [];
  const queue: Uint8Array[] = [];
  const feed = (data: string | Uint8Array) => {
    const bytes = typeof data === "string" ? enc.encode(data) : data;
    for (let i = 0; i < bytes.length; i += 7) queue.push(bytes.slice(i, i + 7));
  };
  feed(script.shift()!);
  const transport: Transport = {
    read: async () => queue.shift(),
    write: async (d) => {
      sent.push(new TextDecoder().decode(d));
      const next = script.shift();
      if (next !== undefined) feed(next);
    },
    close: async () => undefined,
  };
  return { transport, sent };
}

describe("ImapSession", () => {
  it("logs in, examines, searches and fetches a literal body", async () => {
    const body = "Subject: Hi\r\nMessage-ID: <a@b>\r\n\r\nHello {3}\r\n";
    const literal = enc.encode(body);
    const { transport, sent } = fakeServer([
      "* OK IMAP ready\r\n",
      "A1 OK LOGIN completed\r\n",
      "* 3 EXISTS\r\n* OK [UIDVALIDITY 42] ok\r\nA2 OK [READ-ONLY] done\r\n",
      "* SEARCH 5 9 12\r\nA3 OK done\r\n",
      new Uint8Array([...enc.encode(`* 1 FETCH (UID 9 BODY[]<0> {${literal.length}}\r\n`), ...literal, ...enc.encode(")\r\nA4 OK done\r\n")]),
    ]);
    const s = new ImapSession(transport);
    await s.greeting();
    await s.login('me@x.com', 'pa"ss\\');
    expect((await s.examine("INBOX")).uidValidity).toBe(42);
    const found = await s.expectOk("UID SEARCH UID 1:* SINCE 1-Jan-2026", "Search");
    expect(parseSearch(found)).toEqual([5, 9, 12]);
    const fetched = parseFetch(await s.expectOk("UID FETCH 9 (UID BODY.PEEK[])", "Fetch"));
    expect(fetched?.uid).toBe(9);
    expect(new TextDecoder().decode(fetched!.raw)).toBe(body);
    expect(sent[0]).toBe('A1 LOGIN "me@x.com" "pa\\"ss\\\\"\r\n');
  });

  it("reads a multi-megabyte literal that spans many network chunks, and the reply after it", async () => {
    const literal = Uint8Array.from({ length: 3_000_000 }, (_, i) => i % 251);
    const queue: Uint8Array[] = [enc.encode("* OK hi\r\n")];
    const transport: Transport = {
      read: async () => queue.shift(),
      write: async () => {
        queue.push(enc.encode(`* 1 FETCH (UID 7 BODY[]<0> {${literal.length}}\r\n`));
        for (let i = 0; i < literal.length; i += 65_536) queue.push(literal.slice(i, i + 65_536));
        queue.push(enc.encode(")\r\nA1 OK done\r\n"));
      },
      close: async () => undefined,
    };
    const s = new ImapSession(transport);
    await s.greeting();
    const fetched = parseFetch(await s.expectOk("UID FETCH 7 (UID BODY.PEEK[]<0.3000000>)", "Fetch"));
    expect(fetched?.raw.length).toBe(literal.length);
    expect(fetched?.raw[250_000]).toBe(literal[250_000]);
  });

  it("reports a failed login without echoing the password", async () => {
    const { transport } = fakeServer(["* OK hi\r\n", "A1 NO [AUTHENTICATIONFAILED] Invalid credentials\r\n"]);
    const s = new ImapSession(transport);
    await s.greeting();
    await expect(s.login("u", "secret-password")).rejects.toThrow(/Login failed: .*Invalid credentials/);
    await expect(s.login("u", "x")).rejects.not.toThrow(/secret-password/);
  });
});

describe("helpers", () => {
  it("returns no uids for an empty search", () => {
    expect(parseSearch({ status: "OK", text: "", untagged: [{ text: "* SEARCH", literals: [] }] })).toEqual([]);
  });
  it("formats IMAP dates", () => expect(imapDate(Date.UTC(2026, 2, 5))).toBe("5-Mar-2026"));
  it("refuses line breaks in arguments", () => expect(() => quote("a\r\nb")).toThrow());
});

describe("parseList", () => {
  const reply = (lines: string[]): Reply => ({ status: "OK", text: "OK", untagged: lines.map((text) => ({ text, literals: [] })) });

  it("reads quoted and atom names with their flags, and skips a name sent as a literal", () => {
    expect(parseList(reply(['* LIST (\\HasNoChildren \\Archive) "." Archive', '* LIST (\\Noselect) NIL "Odd \\"name\\""', '* LIST () "/" {12}']))).toEqual([
      { name: "Archive", flags: ["\\HasNoChildren", "\\Archive"] },
      { name: 'Odd "name"', flags: ["\\Noselect"] },
    ]);
  });
});
