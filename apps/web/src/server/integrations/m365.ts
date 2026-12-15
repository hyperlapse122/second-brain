import type { Email } from "postal-mime";
import { z } from "zod";
import { readCapped } from "../lib/read-capped.ts";
import { mailContext } from "./mail/context.ts";
import { parseMail } from "./mail/pipeline.ts";
import { mirrorMail, reconcileMail } from "./mail/sync.ts";
import { GraphClient, GraphError } from "./graph-client.ts";
import { coversScopes, m365ConfigSchema, M365Tokens, partNotGrantedMessage } from "./m365-auth.ts";
import { parseOAuthSecret, serializeOAuthSecret, SigninRequiredError } from "./oauth.ts";
import {
  advance,
  byInternetIdUrl,
  DISCARD_FOLDER_URLS,
  externalIdOf,
  IMMUTABLE_IDS,
  listFresh,
  MAX_MIME_BYTES,
  messageUrl,
  mimeUrl,
  previewMail,
  readCursor,
  type GraphMessage,
  type GraphPage,
} from "./m365-graph.ts";
import { syncCalendar } from "./outlook-calendar.ts";
import { itemProgress } from "./progress.ts";
import { syncChats } from "./teams.ts";
import { CALENDAR_QUERIES, CHAT_QUERIES, MAIL_QUERIES, QUERIES } from "./query-cost.ts";
import { MAX_ITEMS_PER_RUN, type MailLocation, type MailPresence, type MailRef, type MailSource, type Provider, type SourceContext, type SyncContext, type SyncOutcome } from "./types.ts";

/** Where Graph keeps one message: its immutable id. */
const locatorSchema = z.object({ id: z.string().min(1) });

/** The id an external id carries when the mail had no Message-ID header. */
const graphIdOf = (externalId: string) => (externalId.startsWith("m365:") ? externalId.slice("m365:".length) : null);

/**
 * One signed-in Graph session. The sync lists and reads new mail through `list` and `mail`; the `MailSource` side
 * finds a mirrored mail again by its immutable id. Graph keeps no session open, so `close` has nothing to do.
 */
export class GraphMailSource implements MailSource {
  private discardFolders: Promise<Set<string>> | undefined;
  /** Entries `locate` saw, so `read` can fall back to a preview for a message too large to download. */
  private readonly seen = new Map<string, GraphMessage>();

  private readonly graph: GraphClient;

  constructor(tokens: M365Tokens) {
    this.graph = new GraphClient(tokens, IMMUTABLE_IDS);
  }

  json<T>(url: string): Promise<T | null> {
    return this.graph.json<T>(url);
  }

  list<T>(url: string): Promise<T> {
    return this.graph.list<T>(url);
  }

  /** The whole message, or a stand-in made from its list entry when it is too large to download. Null on 404. */
  async mail(message: GraphMessage): Promise<Email | null> {
    const response = await this.graph.call(mimeUrl(message.id));
    if (!response) return null;
    const mime = await readCapped(response, MAX_MIME_BYTES);
    return mime ? parseMail(mime) : previewMail(message);
  }

  location(message: GraphMessage): MailLocation {
    return { locator: { id: message.id }, url: message.webLink ?? null };
  }

  /** Deleted Items and Junk Email: a message only there counts as gone, as a trashed or junk IMAP mail does. */
  private discardIds(): Promise<Set<string>> {
    return (this.discardFolders ??= Promise.all(DISCARD_FOLDER_URLS.map((url) => this.json<{ id: string }>(url))).then(
      (folders) => new Set(folders.flatMap((f) => (f ? [f.id] : []))),
    ));
  }

  async locate(ref: MailRef): Promise<MailPresence> {
    const stored = locatorSchema.safeParse(ref.locator).data?.id;
    // A mail mirrored without a Message-ID before ids were immutable is known by an id that a move changes.
    const legacy = stored ? null : graphIdOf(ref.externalId);
    const id = stored ?? legacy;
    const candidates = id
      ? [await this.json<GraphMessage>(messageUrl(id))].filter((m): m is GraphMessage => m !== null)
      : ((await this.list<GraphPage>(byInternetIdUrl(ref.externalId))).value ?? []);
    if (candidates.length === 0) return legacy ? { state: "unknown" } : { state: "gone" };
    // A copy may sit in Deleted Items while another is still filed: the filed one wins.
    const discard = await this.discardIds();
    const message = candidates.find((m) => !m.parentFolderId || !discard.has(m.parentFolderId));
    if (!message) return { state: "gone" };
    this.seen.set(message.id, message);
    return { state: "present", at: this.location(message) };
  }

  async read(at: MailLocation): Promise<Email | null> {
    const { id } = locatorSchema.parse(at.locator);
    return this.mail(this.seen.get(id) ?? { id, receivedDateTime: "" });
  }

  async close(): Promise<void> {}
}

function openSource({ secret, config: raw, patchSecret }: SourceContext): GraphMailSource {
  const config = m365ConfigSchema.parse(raw);
  return new GraphMailSource(new M365Tokens({ config, secret: parseOAuthSecret(secret), patch: patchSecret, now: () => Date.now() }));
}

/** The mail half of a Microsoft 365 row's sync: new inbox mail into notes, then a deletion check on mirrored ones. */
export async function syncMail(ctx: SyncContext): Promise<SyncOutcome> {
  const { integration, config: raw, cursor: rawCursor, mirror, now, saveCursor } = ctx;
  const config = m365ConfigSchema.parse(raw);
  const source = openSource(ctx);
  const mail = mailContext(integration.workspaceId, config.mail);

  let cursor = readCursor(rawCursor, now);
  const progress = itemProgress(rawCursor, saveCursor);
  const fresh = await listFresh(cursor, MAX_ITEMS_PER_RUN, (url) => source.list<GraphPage>(url));
  let created = 0;
  for (const message of fresh) {
    const externalId = externalIdOf(message);
    if (!(await mirror.has(externalId))) {
      const kept = await progress.run({ ...cursor }, message.id, async () => {
        const read = await source.mail(message);
        return read ? mirrorMail(mirror, read, mail, { externalId, at: source.location(message), now }) : false;
      });
      if (kept === true) created++;
    }
    cursor = advance(cursor, message);
  }
  const removed = await reconcileMail(source, mirror, now);
  return { cursor: { ...cursor }, created, updated: 0, removed };
}

/**
 * What one Microsoft sign-in feeds. Each part keeps its own cursor under its key and writes notes under its own
 * `source`, so mail notes stay `m365`, chat notes stay `teams`, and calendar notes stay `outlook-calendar`. `scope` is
 * the Graph permission the part reads with and `label` names the part to the owner when the login lacks it.
 */
const PARTS = [
  { key: "mail", label: "메일", scope: "Mail.Read", source: "m365", sync: syncMail },
  { key: "chat", label: "Teams 채팅", scope: "Chat.Read", source: "teams", sync: syncChats },
  { key: "calendar", label: "일정", scope: "Calendars.Read", source: "outlook-calendar", sync: syncCalendar },
] as const;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The stored cursor split by part. A cursor with no part keys is a mail cursor from before mail and chats shared a
 * row (or one that code from then wrote back), so mail resumes where it was instead of reading days again.
 */
function splitCursor(cursor: Record<string, unknown>): Record<string, Record<string, unknown>> {
  const split = PARTS.some(({ key }) => isRecord(cursor[key]));
  return Object.fromEntries(PARTS.map(({ key }) => [key, split ? (isRecord(cursor[key]) ? cursor[key] : {}) : key === "mail" ? cursor : {}]));
}

export const provider: Provider = {
  // The sync's own token refresh and one more per part (each part holds its own tokens and refreshes on a 401), the
  // three parts at their worst, and the cursor save a failing run makes.
  maxQueries: (1 + PARTS.length) * QUERIES.secretRotation + MAIL_QUERIES + CHAT_QUERIES + CALENDAR_QUERIES + QUERIES.cursorSave,
  parseConfig: (raw) => m365ConfigSchema.parse(raw),

  // There is nothing to check against Microsoft before the owner signs in; the sign-in itself proves the tenant and client.
  async validate(_secret, raw) {
    const config = m365ConfigSchema.parse(raw);
    return { label: config.upn ?? config.tenantId };
  },

  openMailSource: async (ctx) => openSource(ctx),

  /**
   * Runs every part against the one sign-in. A part whose Graph scope the login was never consented to is skipped with
   * an error naming it, and a part that fails does not hold back the others: their positions are saved, and the run
   * then fails with a lost sign-in first, else with every part's error, so the row shows what the owner must do.
   */
  async sync(ctx) {
    // Refresh a stale token first, so the scope checked below is the one Graph will honor.
    const tokens = new M365Tokens({ config: m365ConfigSchema.parse(ctx.config), secret: parseOAuthSecret(ctx.secret), patch: ctx.patchSecret, now: () => Date.now() });
    await tokens.graph();
    const secret = serializeOAuthSecret(tokens.stored);
    const start = splitCursor(ctx.cursor);
    const cursor: Record<string, unknown> = { ...start };
    const tally = { created: 0, updated: 0, removed: 0 };
    const errors: unknown[] = [];
    for (const part of PARTS) {
      try {
        if (!coversScopes(tokens.grantedScope, part.scope)) throw new Error(partNotGrantedMessage(part.label));
        const outcome = await part.sync({
          ...ctx,
          secret,
          cursor: start[part.key] ?? {},
          mirror: ctx.mirror.forSource(part.source),
          // A part that fails keeps the position it saved last, as a failed single-source run would.
          saveCursor: (next) => {
            cursor[part.key] = next;
            return ctx.saveCursor({ ...cursor });
          },
        });
        cursor[part.key] = outcome.cursor;
        tally.created += outcome.created;
        tally.updated += outcome.updated;
        tally.removed += outcome.removed;
      } catch (error) {
        // The scope check above already passed, so a Graph refusal here is the service's own (a mailbox without REST, no
        // Teams license). Signing in again would not fix it: keep Graph's answer and say which part it stopped.
        errors.push(error instanceof GraphError ? new Error(`${part.label}: ${error.message}`) : error);
      }
    }
    if (errors.length > 0) {
      await ctx.saveCursor(cursor);
      const signin = errors.find((e) => e instanceof SigninRequiredError);
      if (signin) throw signin;
      throw errors.length === 1 ? errors[0] : new Error(errors.map((e) => (e instanceof Error ? e.message : String(e))).join(" "));
    }
    return { cursor, ...tally };
  },
};
