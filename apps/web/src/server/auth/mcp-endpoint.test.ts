import { expect, it, vi } from "vitest";
import { handleMcpEndpoint } from "./mcp-endpoint.ts";

vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../db/client.ts", () => ({ db: () => ({}) }));
vi.mock("./options.ts", () => ({ authOptions: () => ({}) }));
vi.mock("./grants.ts", () => ({ callerFromToken: async () => ({}) }));
vi.mock("../mcp/server.ts", () => ({ handleMcp: () => new Response("ok") }));
const betterAuth = vi.hoisted(() => vi.fn());
vi.mock("better-auth", () => ({ betterAuth }));
vi.mock("@better-auth/mcp", () => ({
  requireMcpAuth: (auth: { $context: Promise<void> }, next: (request: Request, claims: object) => Promise<Response>) =>
    async (request: Request) => {
      await auth.$context;
      return next(request, {});
    },
}));

it("serves the next OAuth request when the first request leaves auth initialization pending", async () => {
  let started!: () => void;
  const initializing = new Promise<void>((resolve) => { started = resolve; });
  betterAuth.mockImplementationOnce(() => {
    started();
    return { $context: new Promise(() => {}) };
  }).mockReturnValue({ $context: Promise.resolve({}) });

  const origin = "https://example.com";
  const post = (signal?: AbortSignal) => handleMcpEndpoint(
    new Request(origin + "/mcp", { method: "POST", headers: { authorization: "Bearer oauth" }, signal }), origin,
  );
  const first = new AbortController();
  void post(first.signal);
  await initializing;
  first.abort();
  expect(await (await post()).text()).toBe("ok");
});
