import { connect } from "cloudflare:sockets";
import type { Email } from "postal-mime";
import { z } from "zod";
import { ImapSession, imapDate, messageIdKey, parseFetch, parseList, parseSearch, type Transport } from "./imap-protocol.ts";
import { mailContext } from "./mail/context.ts";
import { captureMail, parseMail } from "./mail/pipeline.ts";
import { mailPolicySchema } from "./mail/policy.ts";
import { reconcileMail } from "./mail/reconcile.ts";
import { mailMeta } from "./mail-note.ts";
import { itemProgress } from "./progress.ts";
import { MAX_ITEMS_PER_RUN, type MailLocation, type MailRef, type MailSource, type Provider } from "./types.ts";

const configSchema = z.object({
  host: z.string().trim().min(1),
  port: z.coerce.number().int().min(1).max(65535).default(993),
  username: z.string().trim().min(1),
  mail: mailPolicySchema.prefault({}),
});
type ImapConfig = z.infer<typeof configSchema>;

/** Where an IMAP server keeps one mail. A UID means nothing outside its mailbox and UIDVALIDITY. */
const locatorSchema = z.object({ mailbox: z.string(), uidValidity: z.number().int(), uid: z.number().int() });
type ImapLocator = z.infer<typeof locatorSchema>;

const DAY = 86_400_000;
const FIRST_RUN_LOOKBACK_DAYS = 3;
/** Body only. With attachments on, a message is fetched whole up to this size; a larger one arrives cut off. */
const BODY_FETCH_BYTES = 262_144;
const ATTACHMENT_FETCH_BYTES = 10_000_000;
const IO_TIMEOUT_MS = 20_000;
const INBOX = "INBOX";
/** Special-use mailboxes (RFC 6154) where an archived mail still lives. A mail only in the trash counts as deleted. */
const ARCHIVE_FLAGS = new Set(["\\all", "\\archive"]);

async function openTransport(host: string, port: number): Promise<Transport> {
  const socket = connect({ hostname: host, port }, { secureTransport: "on", allowHalfOpen: false });
  const reader = socket.readable.getReader();
  const writer = socket.writable.getWriter();
  const timed = <T>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`IMAP server did not answer within ${IO_TIMEOUT_MS / 1000}s`)), IO_TIMEOUT_MS);
    });
    return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
  };
  await timed(socket.opened);
  return {
    read: () => timed(reader.read()).then((r) => (r.done ? undefined : r.value)),
    write: (data) => timed(writer.write(data)),
    close: async () => {
      await socket.close().catch(() => undefined);
    },
  };
}

async function login(config: ImapConfig, password: string): Promise<ImapSession> {
  const session = new ImapSession(await openTransport(config.host, config.port));
  try {
    await session.greeting();
    await session.login(config.username, password);
    return session;
  } catch (error) {
    await session.logout();
    throw error;
  }
}

/** The Message-ID an external id carries. A mail without one was mirrored as `uid:<validity>:<uid>`. */
const messageIdOf = (externalId: string) => (externalId.startsWith("uid:") ? null : externalId);

/** Gmail can open a mail by its Message-ID; other IMAP servers have no web page to link to. */
export function imapWebLink(host: string, messageId: string | null): string | null {
  if (!messageId || !/(^|\.)(gmail|googlemail)\.com$/i.test(host)) return null;
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${messageId.replace(/^<|>$/g, "")}`)}`;
}

/** One logged-in IMAP session, used to read originals back and to see which mails still exist. Read-only (EXAMINE). */
export class ImapMailSource implements MailSource {
  private selected: { mailbox: string; uidValidity: number } | null = null;
  private archives: string[] | null = null;

  constructor(
    private readonly session: ImapSession,
    private readonly config: ImapConfig,
  ) {}

  /** Opens a mailbox unless it is open already, and returns its UIDVALIDITY. */
  async select(mailbox: string): Promise<number> {
    if (this.selected?.mailbox === mailbox) return this.selected.uidValidity;
    this.selected = null;
    const { uidValidity } = await this.session.examine(mailbox);
    this.selected = { mailbox, uidValidity };
    return uidValidity;
  }

  /** The open mailbox's message with this UID, up to the size the policy allows; null when there is none. */
  async fetch(uid: number): Promise<Uint8Array | null> {
    const bytes = this.config.mail.attachments ? ATTACHMENT_FETCH_BYTES : BODY_FETCH_BYTES;
    const reply = await this.session.expectOk(`UID FETCH ${uid} (UID BODY.PEEK[]<0.${bytes}>)`, "Fetch");
    return parseFetch(reply)?.raw ?? null;
  }

  async search(criteria: string): Promise<number[]> {
    return parseSearch(await this.session.expectOk(`UID SEARCH ${criteria}`, "Search"));
  }

  location(locator: ImapLocator, messageId: string | null): MailLocation {
    return { locator, url: imapWebLink(this.config.host, messageId) };
  }

  /** The inbox, then the archive mailboxes the server marks as such. */
  private async mailboxes(): Promise<string[]> {
    if (!this.archives) {
      const reply = await this.session.command(`LIST "" "*"`);
      const listed = reply.status === "OK" ? parseList(reply) : [];
      this.archives = listed.filter((m) => m.flags.some((f) => ARCHIVE_FLAGS.has(f.toLowerCase()))).map((m) => m.name);
    }
    return [INBOX, ...this.archives.filter((m) => m.toUpperCase() !== INBOX)];
  }

  /** Looks the mail up by Message-ID wherever it may have been moved. */
  private async findByMessageId(messageId: string): Promise<ImapLocator | null> {
    for (const mailbox of await this.mailboxes()) {
      const uidValidity = await this.select(mailbox);
      const [uid] = await this.search(`${messageIdKey(messageId)} UNDELETED`);
      if (uid) return { mailbox, uidValidity, uid };
    }
    return null;
  }

  /** The stored place, if it still holds the mail. */
  private async atLocator(raw: Record<string, unknown> | null): Promise<ImapLocator | null> {
    const parsed = locatorSchema.safeParse(raw);
    if (!parsed.success) return null;
    const locator = parsed.data;
    if ((await this.select(locator.mailbox).catch(() => null)) !== locator.uidValidity) return null;
    const [uid] = await this.search(`UID ${locator.uid} UNDELETED`);
    return uid === locator.uid ? locator : null;
  }

  private async locate(ref: MailRef): Promise<ImapLocator | null> {
    const messageId = messageIdOf(ref.externalId);
    return (await this.atLocator(ref.locator)) ?? (messageId ? await this.findByMessageId(messageId) : null);
  }

  async read(ref: MailRef): Promise<{ mail: Email; at: MailLocation } | null> {
    const locator = await this.locate(ref);
    if (!locator) return null;
    await this.select(locator.mailbox);
    const raw = await this.fetch(locator.uid);
    return raw ? { mail: await parseMail(raw), at: this.location(locator, messageIdOf(ref.externalId)) } : null;
  }

  async probe(refs: readonly MailRef[]): Promise<Map<string, MailLocation | null>> {
    const seen = new Map<string, MailLocation | null>();
    for (const ref of refs) {
      const messageId = messageIdOf(ref.externalId);
      try {
        const locator = await this.locate(ref);
        // Without a Message-ID a mail is only known by its UID, which a new UIDVALIDITY voids: that cannot be told from gone.
        if (locator) seen.set(ref.externalId, this.location(locator, messageId));
        else if (messageId || locatorSchema.safeParse(ref.locator).success) seen.set(ref.externalId, null);
      } catch (error) {
        console.error("IMAP check failed", error instanceof Error ? error.message : error);
      }
    }
    return seen;
  }

  close(): Promise<void> {
    return this.session.logout();
  }
}

async function openSource(config: ImapConfig, password: string): Promise<ImapMailSource> {
  return new ImapMailSource(await login(config, password), config);
}

export const provider: Provider = {
  parseConfig: (raw) => configSchema.parse(raw),

  async validate(password, raw) {
    const config = configSchema.parse(raw);
    const source = await openSource(config, password);
    try {
      await source.select(INBOX);
    } finally {
      await source.close();
    }
    return { label: config.username };
  },

  async openMailSource({ secret, config }) {
    return openSource(configSchema.parse(config), secret);
  },

  async sync({ integration, secret, config: raw, cursor, mirror, now, saveCursor }) {
    const config = configSchema.parse(raw);
    const mail = mailContext(integration.workspaceId, config.mail);
    const source = await openSource(config, secret);
    let created = 0;
    try {
      const uidValidity = await source.select(INBOX);
      const sameBox = cursor.uidValidity === uidValidity;
      let lastUid = sameBox ? Number(cursor.lastUid ?? 0) : 0;
      const since = imapDate(now - (lastUid ? 30 : FIRST_RUN_LOOKBACK_DAYS) * DAY);
      // `n:*` always matches the newest message, even when it is older than n.
      const uids = (await source.search(`UID ${lastUid + 1}:* SINCE ${since}`)).filter((uid) => uid > lastUid).slice(0, MAX_ITEMS_PER_RUN);
      const progress = itemProgress(cursor, saveCursor);
      for (const uid of uids) {
        const kept = await progress.run({ uidValidity, lastUid }, `uid:${uidValidity}:${uid}`, async () => {
          const message = await source.fetch(uid);
          if (!message) return false;
          const parsed = await parseMail(message);
          const messageId = mailMeta(parsed).messageId;
          const externalId = messageId ?? `uid:${uidValidity}:${uid}`;
          if (await mirror.has(externalId)) return false;
          const at = source.location({ mailbox: INBOX, uidValidity, uid }, messageId);
          const capture = await captureMail(parsed, mail, { id: externalId, url: at.url });
          if (!capture) return false;
          await mirror.upsert({
            externalId,
            version: "1",
            title: capture.title,
            content: capture.content,
            original: capture.original,
            externalUrl: at.url,
            locator: at.locator,
            tags: capture.tags,
            createdAt: capture.sentAt && capture.sentAt <= now ? capture.sentAt : undefined,
          });
          return true;
        });
        if (kept === true) created++;
        lastUid = uid;
      }
      const removed = await reconcileMail(source, mirror, now);
      return { cursor: { uidValidity, lastUid }, created, updated: 0, removed };
    } finally {
      await source.close();
    }
  },
};
