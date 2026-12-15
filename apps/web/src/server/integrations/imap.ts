import { connect } from "cloudflare:sockets";
import type { Email } from "postal-mime";
import { z } from "zod";
import { ImapSession, imapDate, messageIdKey, parseFetch, parseList, parseSearch, type ListedMailbox, type Transport } from "./imap-protocol.ts";
import { mailContext } from "./mail/context.ts";
import { parseMail } from "./mail/pipeline.ts";
import { mailPolicySchema } from "./mail/policy.ts";
import { mirrorMail, reconcileMail } from "./mail/sync.ts";
import { mailMeta } from "./mail-note.ts";
import { itemProgress } from "./progress.ts";
import { MAIL_QUERIES } from "./query-cost.ts";
import { MAX_ITEMS_PER_RUN, type MailLocation, type MailPresence, type MailRef, type MailSource, type Provider } from "./types.ts";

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
/** Special-use mailboxes (RFC 6154) where an archived mail lives; searched first. */
const ARCHIVE_FLAGS = new Set(["\\all", "\\archive"]);
/** Special-use mailboxes that hold deleted or junk mail: a mail found only there counts as gone. */
const DISCARD_FLAGS = new Set(["\\trash", "\\junk"]);
/** The same mailboxes by name, for servers without special-use flags. Non-ASCII names arrive in modified UTF-7, so only English ones are matched. */
const DISCARD_NAMES = /^(trash|bin|deleted( items| messages)?|junk|spam|bulk mail)$/i;
const NOT_SELECTABLE = new Set(["\\noselect", "\\nonexistent"]);
/** Mailboxes one search for a moved mail may open. An account with more leaves the rest unsearched, so not-found is unknown. */
const MAX_SEARCH_MAILBOXES = 40;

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

/** The Message-ID an external id carries. A mail without one was mirrored as `uid:<validity>:<uid>`. */
const messageIdOf = (externalId: string) => (externalId.startsWith("uid:") ? null : externalId);

/** Gmail can open a mail by its Message-ID; other IMAP servers have no web page to link to. */
export function imapWebLink(host: string, messageId: string | null): string | null {
  if (!messageId || !/(^|\.)(gmail|googlemail)\.com$/i.test(host)) return null;
  return `https://mail.google.com/mail/u/0/#search/${encodeURIComponent(`rfc822msgid:${messageId.replace(/^<|>$/g, "")}`)}`;
}

/** Where a mail mirrored without a Message-ID was: its id names the inbox UID it was read from. */
function legacyLocator(externalId: string): ImapLocator | null {
  const match = /^uid:(\d+):(\d+)$/.exec(externalId);
  return match ? { mailbox: INBOX, uidValidity: Number(match[1]), uid: Number(match[2]) } : null;
}

/** The last segment of a mailbox path, for servers that do not flag their trash and junk folders. */
const leafName = (name: string) => name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf(".")) + 1);

/** A mailbox a deleted mail lands in, or one no mail is filed in: a mail found only there counts as gone. */
function isDiscard({ name, flags }: ListedMailbox): boolean {
  const lower = flags.map((f) => f.toLowerCase());
  return lower.some((f) => DISCARD_FLAGS.has(f)) || DISCARD_NAMES.test(leafName(name));
}

/** Mailboxes searched for a mail that left its place, and whether they are every mailbox it could be in. */
interface SearchPlan {
  mailboxes: string[];
  complete: boolean;
}

/**
 * One logged-in IMAP session, read-only (EXAMINE). The sync reads new mail through `select`, `search`, and `fetch`;
 * the `MailSource` side finds a mirrored mail again wherever it was filed.
 */
export class ImapMailSource implements MailSource {
  private selected: { mailbox: string; uidValidity: number } | null = null;
  private plan: SearchPlan | null = null;

  constructor(
    private readonly session: ImapSession,
    private readonly config: ImapConfig,
  ) {}

  /** Opens a mailbox unless it is open already, and returns its UIDVALIDITY. Throws when the server refuses it. */
  async select(mailbox: string): Promise<number> {
    const opened = await this.trySelect(mailbox);
    if (opened === null) throw new Error(`The IMAP server would not open ${mailbox}`);
    return opened;
  }

  /** Like `select`, but a mailbox that no longer exists is null. */
  private async trySelect(mailbox: string): Promise<number | null> {
    if (this.selected?.mailbox === mailbox) return this.selected.uidValidity;
    this.selected = null;
    const opened = await this.session.tryExamine(mailbox);
    if (opened) this.selected = { mailbox, uidValidity: opened.uidValidity };
    return opened?.uidValidity ?? null;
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

  /**
   * The inbox, then archives, then every other selectable mailbox except trash and junk. The plan is complete only
   * when LIST answered and nothing was left out for the cap; otherwise a mail not found is unknown, not gone.
   */
  private async searchPlan(): Promise<SearchPlan> {
    if (this.plan) return this.plan;
    const reply = await this.session.command(`LIST "" "*"`);
    if (reply.status !== "OK") return (this.plan = { mailboxes: [INBOX], complete: false });
    const listed = parseList(reply);
    // A name sent as a literal is not parsed, so a mailbox may be missing from the plan.
    const everyName = listed.length === reply.untagged.filter((u) => /^\* LIST /i.test(u.text)).length;
    const filed = listed.filter((m) => !m.flags.some((f) => NOT_SELECTABLE.has(f.toLowerCase())) && !isDiscard(m) && m.name.toUpperCase() !== INBOX);
    const archives = filed.filter((m) => m.flags.some((f) => ARCHIVE_FLAGS.has(f.toLowerCase())));
    const ordered = [INBOX, ...archives.map((m) => m.name), ...filed.filter((m) => !archives.includes(m)).map((m) => m.name)];
    return (this.plan = { mailboxes: ordered.slice(0, MAX_SEARCH_MAILBOXES), complete: everyName && ordered.length <= MAX_SEARCH_MAILBOXES });
  }

  /** The stored place, if it still holds the mail. */
  private async atLocator(locator: ImapLocator): Promise<boolean> {
    if ((await this.trySelect(locator.mailbox)) !== locator.uidValidity) return false;
    const [uid] = await this.search(`UID ${locator.uid} UNDELETED`);
    return uid === locator.uid;
  }

  async locate(ref: MailRef): Promise<MailPresence> {
    const messageId = messageIdOf(ref.externalId);
    const stored = locatorSchema.safeParse(ref.locator).data ?? legacyLocator(ref.externalId);
    if (stored && (await this.atLocator(stored))) return { state: "present", at: this.location(stored, messageId) };
    // Without a Message-ID the mail cannot be looked for elsewhere: it may have moved, so that is not gone.
    if (!messageId) return { state: "unknown" };
    const plan = await this.searchPlan();
    for (const mailbox of plan.mailboxes) {
      const uidValidity = await this.trySelect(mailbox);
      if (uidValidity === null) continue;
      const [uid] = await this.search(`${messageIdKey(messageId)} UNDELETED`);
      if (uid) return { state: "present", at: this.location({ mailbox, uidValidity, uid }, messageId) };
    }
    return plan.complete ? { state: "gone" } : { state: "unknown" };
  }

  async read(at: MailLocation): Promise<Email | null> {
    const locator = locatorSchema.parse(at.locator);
    if ((await this.trySelect(locator.mailbox)) !== locator.uidValidity) return null;
    const raw = await this.fetch(locator.uid);
    return raw ? parseMail(raw) : null;
  }

  close(): Promise<void> {
    return this.session.logout();
  }
}

async function openSource(config: ImapConfig, password: string): Promise<ImapMailSource> {
  const session = new ImapSession(await openTransport(config.host, config.port));
  try {
    await session.greeting();
    await session.login(config.username, password);
  } catch (error) {
    await session.logout();
    throw error;
  }
  return new ImapMailSource(session, config);
}

export const provider: Provider = {
  maxQueries: MAIL_QUERIES,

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

  openMailSource: ({ secret, config }) => openSource(configSchema.parse(config), secret),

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
          return mirrorMail(mirror, parsed, mail, { externalId, at: source.location({ mailbox: INBOX, uidValidity, uid }, messageId), now });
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
