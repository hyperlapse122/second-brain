import { M365_NAME, type M365Tokens } from "./m365-auth.ts";
import { bearerCall } from "./oauth.ts";

export class GraphError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function graphError(response: Response): Promise<GraphError> {
  const body = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string } };
  const retry = response.status === 429 ? ` (retry after ${response.headers.get("retry-after") ?? "?"}s)` : "";
  return new GraphError(`Microsoft Graph answered ${response.status}${body.error?.code ? ` ${body.error.code}` : ""}${retry}`, response.status);
}

/** One signed-in Graph session: bearer tokens, one refresh on a stale token, and plain errors. */
export class GraphClient {
  constructor(
    private readonly tokens: Pick<M365Tokens, "graph">,
    private readonly headers: Record<string, string> = {},
  ) {}

  /** One Graph call for one item. Null on 404: the item was deleted. */
  call(url: string): Promise<Response | null> {
    return bearerCall((force) => this.tokens.graph(force), url, { headers: this.headers }, { fail: graphError, nullOn404: true, provider: M365_NAME });
  }

  async json<T>(url: string): Promise<T | null> {
    const response = await this.call(url);
    return response ? ((await response.json()) as T) : null;
  }

  /** One page of a collection. A 404 means the account's mailbox, calendar or chats cannot be reached, so it is a `GraphError`, never an empty page. */
  async list<T>(url: string): Promise<T> {
    const response = await bearerCall((force) => this.tokens.graph(force), url, { headers: this.headers }, { fail: graphError, provider: M365_NAME });
    return (await response.json()) as T;
  }
}
