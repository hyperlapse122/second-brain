import type { Email } from "postal-mime";
import { z } from "zod";
import { readCapped } from "../lib/read-capped.ts";
import { mailContext } from "./mail/context.ts";
import { captureMail, parseMail } from "./mail/pipeline.ts";
import { reconcileMail } from "./mail/reconcile.ts";
import { m365ConfigSchema, M365Tokens, parseM365Secret, SigninRequiredError } from "./m365-auth.ts";
import {
  advance,
  byInternetIdUrl,
  DELETED_ITEMS_URL,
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
import { itemProgress } from "./progress.ts";
import { MAX_ITEMS_PER_RUN, timeoutSignal, type MailLocation, type MailRef, type MailSource, type Provider, type SourceContext } from "./types.ts";

class GraphError extends Error {}

async function graphError(response: Response): Promise<GraphError> {
  const body = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  const retry = response.status === 429 ? ` (retry after ${response.headers.get("retry-after") ?? "?"}s)` : "";
  return new GraphError(`Microsoft Graph answered ${response.status}${body.error?.code ? ` ${body.error.code}` : ""}${retry}`);
}

/** Where Graph keeps one message: its immutable id. */
const locatorSchema = z.object({ id: z.string().min(1) });

/** The id an external id carries when the mail had no Message-ID header. */
const graphIdOf = (externalId: string) => (externalId.startsWith("m365:") ? externalId.slice("m365:".length) : null);

/** One signed-in Graph session: reads new mail for the sync, and reads originals back for the brain. */
export class GraphMailSource implements MailSource {
  private deletedItems: Promise<string | null> | undefined;

  constructor(private readonly tokens: M365Tokens) {}

  /** One Graph call; a 401 means the access token went stale early, so it refreshes once and tries again. Null on 404. */
  private async call(url: string): Promise<Response | null> {
    const send = async (force: boolean) =>
      fetch(url, { headers: { authorization: `Bearer ${await this.tokens.graph(force)}`, ...IMMUTABLE_IDS }, signal: timeoutSignal() });
    let response = await send(false);
    if (response.status === 401) {
      response = await send(true);
      if (response.status === 401) throw new SigninRequiredError();
    }
    if (response.status === 404) return null;
    if (!response.ok) throw await graphError(response);
    return response;
  }

  async json<T>(url: string): Promise<T | null> {
    const response = await this.call(url);
    return response ? ((await response.json()) as T) : null;
  }

  /** The whole message, or a stand-in made from its list entry when it is too large to download. */
  async mail(message: GraphMessage): Promise<Email> {
    const response = await this.call(mimeUrl(message.id));
    const mime = response ? await readCapped(response, MAX_MIME_BYTES) : null;
    return mime ? parseMail(mime) : previewMail(message);
  }

  location(message: GraphMessage): MailLocation {
    return { locator: { id: message.id }, url: message.webLink ?? null };
  }

  private deletedItemsId(): Promise<string | null> {
    return (this.deletedItems ??= this.json<{ id: string }>(DELETED_ITEMS_URL).then((folder) => folder?.id ?? null));
  }

  /** The message as it is now, or null when it is gone or sits in Deleted Items. */
  private async find(ref: MailRef): Promise<GraphMessage | null> {
    const id = locatorSchema.safeParse(ref.locator).data?.id ?? graphIdOf(ref.externalId);
    const message = id
      ? await this.json<GraphMessage>(messageUrl(id))
      : ((await this.json<GraphPage>(byInternetIdUrl(ref.externalId)))?.value?.[0] ?? null);
    if (!message) return null;
    return message.parentFolderId && message.parentFolderId === (await this.deletedItemsId()) ? null : message;
  }

  async read(ref: MailRef): Promise<{ mail: Email; at: MailLocation } | null> {
    const message = await this.find(ref);
    return message ? { mail: await this.mail(message), at: this.location(message) } : null;
  }

  async probe(refs: readonly MailRef[]): Promise<Map<string, MailLocation | null>> {
    const seen = new Map<string, MailLocation | null>();
    for (const ref of refs) {
      try {
        const message = await this.find(ref);
        seen.set(ref.externalId, message ? this.location(message) : null);
      } catch (error) {
        // A sign-in that is gone stops the whole check; anything else only skips this mail until the next run.
        if (error instanceof SigninRequiredError) throw error;
        console.error("Graph check failed", error instanceof Error ? error.message : error);
      }
    }
    return seen;
  }

  async close(): Promise<void> {}
}

function openSource({ secret, config: raw, patchSecret }: SourceContext): GraphMailSource {
  const config = m365ConfigSchema.parse(raw);
  return new GraphMailSource(new M365Tokens({ config, secret: parseM365Secret(secret), patch: patchSecret, now: () => Date.now() }));
}

export const provider: Provider = {
  needsSignin: true,
  parseConfig: (raw) => m365ConfigSchema.parse(raw),

  // There is nothing to check against Microsoft before the owner signs in; the sign-in itself proves the tenant and client.
  async validate(_secret, raw) {
    const config = m365ConfigSchema.parse(raw);
    return { label: config.upn ?? config.tenantId };
  },

  async openMailSource(ctx) {
    return openSource(ctx);
  },

  async sync(ctx) {
    const { integration, config: raw, cursor: rawCursor, mirror, now, saveCursor } = ctx;
    const config = m365ConfigSchema.parse(raw);
    const source = openSource(ctx);
    const mail = mailContext(integration.workspaceId, config.mail);

    let cursor = readCursor(rawCursor, now);
    const progress = itemProgress(rawCursor, saveCursor);
    const fresh = await listFresh(cursor, MAX_ITEMS_PER_RUN, async (url) => (await source.json<GraphPage>(url)) ?? {});
    let created = 0;
    for (const message of fresh) {
      const externalId = externalIdOf(message);
      if (!(await mirror.has(externalId))) {
        const kept = await progress.run({ ...cursor }, message.id, async () => {
          const at = source.location(message);
          const capture = await captureMail(await source.mail(message), mail, { id: externalId, url: at.url });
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
      }
      cursor = advance(cursor, message);
    }
    const removed = await reconcileMail(source, mirror, now);
    return { cursor: { ...cursor }, created, updated: 0, removed };
  },
};
