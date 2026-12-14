import { connect } from "cloudflare:sockets";
import { z } from "zod";
import { ImapSession, imapDate, parseFetch, parseSearch, type Transport } from "./imap-protocol.ts";
import { mailContext } from "./mail/context.ts";
import { captureMail, parseMail } from "./mail/pipeline.ts";
import { mailPolicySchema } from "./mail/policy.ts";
import { mailMeta } from "./mail-note.ts";
import { itemProgress } from "./progress.ts";
import { MAX_ITEMS_PER_RUN, type Provider } from "./types.ts";

const configSchema = z.object({
  host: z.string().trim().min(1),
  port: z.coerce.number().int().min(1).max(65535).default(993),
  username: z.string().trim().min(1),
  mail: mailPolicySchema.prefault({}),
});
type ImapConfig = z.infer<typeof configSchema>;

const DAY = 86_400_000;
const FIRST_RUN_LOOKBACK_DAYS = 3;
/** Body only. With attachments on, a message is fetched whole up to this size; a larger one arrives cut off. */
const BODY_FETCH_BYTES = 262_144;
const ATTACHMENT_FETCH_BYTES = 10_000_000;
const IO_TIMEOUT_MS = 20_000;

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

async function openMailbox(config: ImapConfig, password: string) {
  const session = new ImapSession(await openTransport(config.host, config.port));
  try {
    await session.greeting();
    await session.login(config.username, password);
    const { uidValidity } = await session.examine("INBOX");
    return { session, uidValidity };
  } catch (error) {
    await session.logout();
    throw error;
  }
}

export const provider: Provider = {
  parseConfig: (raw) => configSchema.parse(raw),

  async validate(password, raw) {
    const config = configSchema.parse(raw);
    const { session } = await openMailbox(config, password);
    await session.logout();
    return { label: config.username };
  },

  async sync({ integration, secret, config: raw, cursor, mirror, now, saveCursor }) {
    const config = configSchema.parse(raw);
    const mail = mailContext(integration.workspaceId, config.mail);
    const fetchBytes = config.mail.attachments ? ATTACHMENT_FETCH_BYTES : BODY_FETCH_BYTES;
    const { session, uidValidity } = await openMailbox(config, secret);
    let created = 0;
    try {
      const sameBox = cursor.uidValidity === uidValidity;
      let lastUid = sameBox ? Number(cursor.lastUid ?? 0) : 0;
      const since = imapDate(now - (lastUid ? 30 : FIRST_RUN_LOOKBACK_DAYS) * DAY);
      const found = await session.expectOk(`UID SEARCH UID ${lastUid + 1}:* SINCE ${since}`, "Search");
      // `n:*` always matches the newest message, even when it is older than n.
      const uids = parseSearch(found).filter((uid) => uid > lastUid).slice(0, MAX_ITEMS_PER_RUN);
      const progress = itemProgress(cursor, saveCursor);
      for (const uid of uids) {
        const kept = await progress.run({ uidValidity, lastUid }, `uid:${uidValidity}:${uid}`, async () => {
          const reply = await session.expectOk(`UID FETCH ${uid} (UID BODY.PEEK[]<0.${fetchBytes}>)`, "Fetch");
          const message = parseFetch(reply);
          if (!message) return false;
          const parsed = await parseMail(message.raw);
          const externalId = mailMeta(parsed).messageId ?? `uid:${uidValidity}:${uid}`;
          const capture = (await mirror.has(externalId)) ? null : await captureMail(parsed, mail);
          if (!capture) return false;
          await mirror.upsert({
            externalId,
            version: "1",
            title: capture.title,
            content: capture.content,
            tags: capture.tags,
            createdAt: capture.sentAt && capture.sentAt <= now ? capture.sentAt : undefined,
          });
          return true;
        });
        if (kept === true) created++;
        lastUid = uid;
      }
      return { cursor: { uidValidity, lastUid }, created, updated: 0, removed: 0 };
    } finally {
      await session.logout();
    }
  },
};
