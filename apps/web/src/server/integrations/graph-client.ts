import type { M365Tokens } from "./m365-auth.ts";
import { SigninRequiredError } from "./oauth.ts";
import { timeoutSignal } from "./types.ts";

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

  /** One Graph call; a 401 means the access token went stale early, so it refreshes once and tries again. Null on 404. */
  async call(url: string): Promise<Response | null> {
    const send = async (force: boolean) => fetch(url, { headers: { authorization: `Bearer ${await this.tokens.graph(force)}`, ...this.headers }, signal: timeoutSignal() });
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
}
