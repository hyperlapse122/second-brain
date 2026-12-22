import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaces } from "./server/db/schema.ts";
import { testDb } from "./server/db/test-sqlite.ts";

const platform = vi.hoisted(() => ({
  db: undefined as unknown,
  pending: [] as Promise<unknown>[],
  vectors: new Map<string, VectorizeVector>(),
}));

vi.mock("cloudflare:workers", () => ({
  WorkerEntrypoint: class {
    constructor(protected ctx: ExecutionContext, protected env: Env) {}
  },
  env: {
    APP_ORIGIN: "https://brain.example",
    BETTER_AUTH_SECRET: "test-only-auth-secret-7qH3wZ9vX5pL",
    ANTHROPIC_API_KEY: "test-only-key",
    AI: {
      run: async (_model: string, input: { text?: string[] }) =>
        input.text ? { data: input.text.map(() => [1, 0]) } : { response: [] },
    },
    VECTORIZE: {
      upsert: async (vectors: VectorizeVector[]) => {
        for (const vector of vectors) platform.vectors.set(vector.id, vector);
      },
      query: async (_values: number[], { filter }: { filter: { workspace_id: string | { $in: string[] } } }) => {
        const scope = typeof filter.workspace_id === "string" ? [filter.workspace_id] : filter.workspace_id.$in;
        return {
          matches: [...platform.vectors.values()]
            .filter((vector) => scope.includes(String(vector.metadata?.workspace_id)))
            .map(({ id, metadata }) => ({ id, metadata, score: 0.9 })),
        };
      },
    },
  },
  waitUntil: (promise: Promise<unknown>) => { platform.pending.push(promise); },
}));
vi.mock("@cloudflare/containers", () => ({ Container: class {}, ContainerProxy: class {} }));
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: async () => new Response("Not found", { status: 404 }) },
  createServerEntry: (entry: unknown) => entry,
}));
vi.mock("@tanstack/ai", () => ({
  chat: async () => ({
    title: "Plant journal",
    tags: ["gardening"],
    kind: "note",
    dueAt: null,
    containerId: null,
    newContainer: null,
    summary: "",
    highlights: [],
  }),
  maxIterations: vi.fn(),
}));
vi.mock("./server/db/client.ts", () => ({ db: () => platform.db }));

const { env } = await import("cloudflare:workers");
const { default: worker, ThinkAgentEntrypoint } = await import("./server.ts");
const ctx = { waitUntil: (promise: Promise<unknown>) => { platform.pending.push(promise); } } as ExecutionContext;
const binding = new ThinkAgentEntrypoint(ctx, env);

const managementTools = [
  "create_workspace", "update_workspace", "list_integrations", "list_github_owners", "create_integration",
  "update_integration", "sync_integration", "set_integration_paused", "delete_integration", "get_inbound_email",
  "set_inbound_email", "export_brain", "import_brain", "list_tokens", "create_token", "revoke_token",
];

let store: ReturnType<typeof testDb>;

beforeEach(() => {
  store = testDb();
  platform.db = store.db;
  platform.vectors.clear();
});

afterEach(async () => {
  await Promise.all(platform.pending.splice(0));
  store.sqlite.close();
});

describe("ThinkAgentEntrypoint", () => {
  it("publishes a stable JSON catalog with input schemas and no management tools", async () => {
    const catalog = await binding.catalog();
    expect(catalog.instructions).toBeTruthy();
    expect(await binding.catalog()).toEqual(catalog);
    expect(JSON.parse(JSON.stringify(catalog))).toEqual(catalog);
    expect(catalog.tools.find(({ name }) => name === "remember")).toMatchObject({
      description: expect.any(String),
      inputSchema: {
        type: "object",
        properties: { content: { type: "string" } },
        required: ["content"],
      },
    });
    expect(catalog.tools.find(({ name }) => name === "recall")?.inputSchema).toMatchObject({
      required: ["query"],
    });
    const names = catalog.tools.map(({ name }) => name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of managementTools) expect(names).not.toContain(name);
  });

  it("returns tool errors for blocked tools, unknown names and malformed inputs", async () => {
    for (const name of [...managementTools, "unknown_tool", "constructor"]) {
      expect(await binding.call(name, {})).toMatchObject({ text: expect.any(String), isError: true });
    }

    for (const input of [null, {}, { content: 12 }, { content: "" }]) {
      expect(await binding.call("remember", input)).toMatchObject({ text: expect.any(String), isError: true });
    }
    expect(await binding.call("create_workspace", { name: "Blocked", slug: "blocked" })).toMatchObject({ isError: true });
    expect(await store.db.select().from(workspaces)).toHaveLength(1);
  });

  it("writes to Personal by default, reads and writes across workspaces, and records the binding actor", async () => {
    await store.db.insert(workspaces).values({ id: "ws_garden", slug: "garden", name: "Garden" });

    const personal = await binding.call("remember", { content: "The calendula seedlings need thinning." });
    const garden = await binding.call("remember", { workspace: "garden", content: "The greenhouse has room for another tray." });
    expect(personal).toEqual({ text: expect.stringContaining("personal/Inbox") });
    expect(garden).toEqual({ text: expect.stringContaining("garden/Inbox") });
    expect(platform.pending).toHaveLength(2);
    await Promise.all(platform.pending.splice(0));
    expect(platform.vectors.size).toBe(2);

    const personalId = personal.text.match(/\[(n_[^\]]+)\]/)?.[1];
    const gardenId = garden.text.match(/\[(n_[^\]]+)\]/)?.[1];
    expect(personalId).toBeDefined();
    expect(gardenId).toBeDefined();

    const recall = await binding.call("recall", { query: "seedlings greenhouse" });
    expect(recall).toEqual({ text: expect.stringContaining(`[${personalId}]`) });
    expect(recall.text).toContain(`[${gardenId}]`);

    const personalRecall = await binding.call("recall", { query: "calendula", workspace: "personal" });
    expect(personalRecall.text).toContain("Plant journal");
    expect(personalRecall.text).toContain("#gardening");
    expect(personalRecall.text).not.toContain(`[${gardenId}]`);

    const history = await binding.call("history", { id: gardenId });
    expect(history).toEqual({ text: expect.stringContaining("binding:think-agent") });
  });
});

describe("public Worker endpoints", () => {
  // These routes need only standard request fields. Node's Request has no Cloudflare metadata.
  const fetchPublic = (request: Request) => worker.fetch(request as Parameters<typeof worker.fetch>[0], env, ctx);

  it("still rejects unauthenticated MCP tool listing", async () => {
    const request = new Request(`${env.APP_ORIGIN}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const response = await fetchPublic(request);
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
  });

  it("still rejects unauthenticated REST recall", async () => {
    const response = await fetchPublic(new Request(`${env.APP_ORIGIN}/api/v1/recall?q=seedlings`));
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toContain("Bearer");
  });
});
