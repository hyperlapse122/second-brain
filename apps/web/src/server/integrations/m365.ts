import { mailContext } from "./mail/context.ts";
import { captureMail, parseMail } from "./mail/pipeline.ts";
import { m365ConfigSchema, M365Tokens, parseM365Secret, SigninRequiredError } from "./m365-auth.ts";
import { advance, externalIdOf, listFresh, MAX_MIME_BYTES, mimeUrl, previewMail, readCursor, type GraphPage } from "./m365-graph.ts";
import { readCapped } from "../lib/read-capped.ts";
import { itemProgress } from "./progress.ts";
import { MAX_ITEMS_PER_RUN, timeoutSignal, type Provider } from "./types.ts";

class GraphError extends Error {}

async function graphError(response: Response): Promise<GraphError> {
  const body = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  const retry = response.status === 429 ? ` (retry after ${response.headers.get("retry-after") ?? "?"}s)` : "";
  return new GraphError(`Microsoft Graph answered ${response.status}${body.error?.code ? ` ${body.error.code}` : ""}${retry}`);
}

export const provider: Provider = {
  needsSignin: true,
  parseConfig: (raw) => m365ConfigSchema.parse(raw),

  // There is nothing to check against Microsoft before the owner signs in; the sign-in itself proves the tenant and client.
  async validate(_secret, raw) {
    const config = m365ConfigSchema.parse(raw);
    return { label: config.upn ?? config.tenantId };
  },

  async sync({ integration, secret, config: raw, cursor: rawCursor, mirror, now, patchSecret, saveCursor }) {
    const config = m365ConfigSchema.parse(raw);
    const tokens = new M365Tokens({ config, secret: parseM365Secret(secret), patch: patchSecret, now: () => Date.now() });
    const mail = mailContext(integration.workspaceId, config.mail);

    /** One Graph call; a 401 means the access token went stale early, so it refreshes once and tries again. */
    const graph = async (url: string): Promise<Response> => {
      let response = await fetch(url, { headers: { authorization: `Bearer ${await tokens.graph()}` }, signal: timeoutSignal() });
      if (response.status === 401) {
        response = await fetch(url, { headers: { authorization: `Bearer ${await tokens.graph(true)}` }, signal: timeoutSignal() });
        if (response.status === 401) throw new SigninRequiredError();
      }
      if (!response.ok) throw await graphError(response);
      return response;
    };

    let cursor = readCursor(rawCursor, now);
    const progress = itemProgress(rawCursor, saveCursor);
    const fresh = await listFresh(cursor, MAX_ITEMS_PER_RUN, async (url) => (await (await graph(url)).json()) as GraphPage);
    let created = 0;
    for (const message of fresh) {
      const externalId = externalIdOf(message);
      if (!(await mirror.has(externalId))) {
        const kept = await progress.run({ ...cursor }, message.id, async () => {
          const mime = await readCapped(await graph(mimeUrl(message.id)), MAX_MIME_BYTES);
          const capture = await captureMail(mime ? await parseMail(mime) : previewMail(message), mail);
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
      }
      cursor = advance(cursor, message);
    }
    return { cursor: { ...cursor }, created, updated: 0, removed: 0 };
  },
};
