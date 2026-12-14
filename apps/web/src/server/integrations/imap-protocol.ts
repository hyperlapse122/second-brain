export interface Transport {
  read(): Promise<Uint8Array | undefined>;
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export interface Untagged {
  text: string;
  literals: Uint8Array[];
}

export interface Reply {
  status: "OK" | "NO" | "BAD";
  text: string;
  untagged: Untagged[];
}

const latin1 = new TextDecoder("latin1");
const encoder = new TextEncoder();
const LITERAL_AT_END = /\{(\d+)\}$/;
/** Above the largest fetch the IMAP provider asks for (10 MB of message), so a capped fetch is never refused. */
const MAX_LITERAL = 12_000_000;

export class ImapError extends Error {}

export function quote(value: string): string {
  if (/[\r\n\0]/.test(value)) throw new ImapError("Illegal character in IMAP argument");
  return `"${value.replace(/[\\"]/g, "\\$&")}"`;
}

export class ImapSession {
  private buffer: Uint8Array = new Uint8Array(0);
  private tagCounter = 0;

  constructor(private readonly transport: Transport) {}

  private async fill(): Promise<void> {
    const chunk = await this.transport.read();
    if (!chunk) throw new ImapError("Connection closed by the server");
    const next = new Uint8Array(this.buffer.length + chunk.length);
    next.set(this.buffer);
    next.set(chunk, this.buffer.length);
    this.buffer = next;
  }

  private async readLine(): Promise<string> {
    for (;;) {
      const end = this.buffer.indexOf(10);
      if (end >= 0) {
        const line = latin1.decode(this.buffer.subarray(0, end)).replace(/\r$/, "");
        this.buffer = this.buffer.subarray(end + 1);
        return line;
      }
      await this.fill();
    }
  }

  /** Chunks are gathered and joined once, so a 10 MB literal is not copied again for every network chunk. */
  private async readBytes(n: number): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let have = 0;
    for (;;) {
      if (this.buffer.length) {
        const take = this.buffer.subarray(0, n - have);
        chunks.push(take);
        have += take.length;
        this.buffer = this.buffer.subarray(take.length);
      }
      if (have >= n) break;
      const chunk = await this.transport.read();
      if (!chunk) throw new ImapError("Connection closed by the server");
      this.buffer = chunk;
    }
    const out = new Uint8Array(n);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  }

  private async readResponse(): Promise<Untagged> {
    let text = await this.readLine();
    const literals: Uint8Array[] = [];
    for (;;) {
      const match = LITERAL_AT_END.exec(text);
      if (!match) return { text, literals };
      const size = Number(match[1]);
      if (size > MAX_LITERAL) throw new ImapError("Literal too large");
      literals.push(await this.readBytes(size));
      text += await this.readLine();
    }
  }

  async greeting(): Promise<void> {
    const first = await this.readResponse();
    if (!/^\* (OK|PREAUTH)/i.test(first.text)) throw new ImapError(`Unexpected greeting: ${first.text.slice(0, 80)}`);
  }

  async command(command: string): Promise<Reply> {
    const tag = `A${++this.tagCounter}`;
    await this.transport.write(encoder.encode(`${tag} ${command}\r\n`));
    const untagged: Untagged[] = [];
    for (;;) {
      const response = await this.readResponse();
      if (response.text.startsWith(`${tag} `)) {
        const [, status = "BAD", ...rest] = response.text.split(" ");
        return { status: status.toUpperCase() as Reply["status"], text: rest.join(" "), untagged };
      }
      untagged.push(response);
    }
  }

  async expectOk(command: string, what: string): Promise<Reply> {
    const reply = await this.command(command);
    if (reply.status !== "OK") throw new ImapError(`${what} failed: ${reply.text.slice(0, 160)}`);
    return reply;
  }

  async login(user: string, password: string): Promise<void> {
    await this.expectOk(`LOGIN ${quote(user)} ${quote(password)}`, "Login");
  }

  async examine(mailbox: string): Promise<{ uidValidity: number }> {
    const reply = await this.expectOk(`EXAMINE ${quote(mailbox)}`, "Opening the mailbox");
    return { uidValidity: parseUidValidity(reply) };
  }

  /** Like `examine`, but a mailbox the server refuses (deleted, renamed) is null instead of an error. */
  async tryExamine(mailbox: string): Promise<{ uidValidity: number } | null> {
    const reply = await this.command(`EXAMINE ${quote(mailbox)}`);
    return reply.status === "OK" ? { uidValidity: parseUidValidity(reply) } : null;
  }

  async logout(): Promise<void> {
    try {
      await this.command("LOGOUT");
    } catch {
      // The server may drop the connection right after BYE.
    }
    await this.transport.close();
  }
}

export function parseUidValidity(reply: Reply): number {
  for (const { text } of reply.untagged) {
    const match = /\[UIDVALIDITY (\d+)\]/i.exec(text);
    if (match) return Number(match[1]);
  }
  return 0;
}

export function parseSearch(reply: Reply): number[] {
  const uids = reply.untagged.flatMap(({ text }) => {
    const match = /^\* SEARCH ?(.*)$/i.exec(text);
    return match?.[1] ? match[1].split(" ").map(Number) : [];
  });
  return uids.filter(Number.isInteger).sort((a, b) => a - b);
}

export function parseFetch(reply: Reply): { uid: number; raw: Uint8Array } | null {
  for (const { text, literals } of reply.untagged) {
    const uid = /\bUID (\d+)/i.exec(text)?.[1];
    if (uid && literals[0]) return { uid: Number(uid), raw: literals[0] };
  }
  return null;
}

export interface ListedMailbox {
  name: string;
  flags: string[];
}

/** `* LIST (\\HasNoChildren \\All) "/" "[Gmail]/All Mail"` lines. A name sent as a literal is skipped. */
export function parseList(reply: Reply): ListedMailbox[] {
  return reply.untagged.flatMap(({ text }) => {
    const match = /^\* LIST \(([^)]*)\) (?:"(?:[^"\\]|\\.)*"|NIL) (.+)$/i.exec(text);
    if (!match) return [];
    const raw = match[2]!.trim();
    const name = raw.startsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, "$1") : raw;
    if (!name || /^\{\d+\}$/.test(raw)) return [];
    return [{ name, flags: match[1]!.split(" ").filter(Boolean) }];
  });
}

/** A Message-ID as an IMAP search key: the header value, quoted. */
export const messageIdKey = (messageId: string) => `HEADER Message-ID ${quote(messageId)}`;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function imapDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCDate()}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
}
