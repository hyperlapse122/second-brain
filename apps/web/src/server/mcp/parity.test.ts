import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { API_ROUTE_PARITY, MCP_EXTRAS, SERVER_FN_PARITY, type Parity } from "./parity.ts";

const server = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(path, "utf8");

function files(dir: string, ext: RegExp): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path, ext) : ext.test(name) && !name.endsWith(".test.ts") ? [path] : [];
  });
}

const serverFns = files(join(server, "fns"), /\.ts$/).flatMap((path) =>
  [...read(path).matchAll(/export\s+const\s+(\w+)\s*=\s*createServerFn\b/g)].map((m) => m[1]!),
);
const apiRoutes = files(join(server, "..", "routes", "api"), /\.tsx?$/).map((p) => p.split("/").pop()!.replace(/\.tsx?$/, ""));
const registered = new Set(
  [join(server, "mcp", "tools.ts"), ...files(join(server, "mcp", "tools"), /\.ts$/)].flatMap((path) =>
    [...read(path).matchAll(/\btool\(\s*"([a-z][a-z0-9_]*)"/g)].map((m) => m[1]!),
  ),
);

const toolOf = (p: Parity) => ("tool" in p ? p.tool : null);

describe("MCP parity", () => {
  it("finds the sources it checks", () => {
    expect(serverFns.length).toBeGreaterThan(20);
    expect(registered.size).toBeGreaterThan(20);
  });

  it("accounts for every server function", () => {
    expect(serverFns.filter((fn) => !(fn in SERVER_FN_PARITY))).toEqual([]);
  });

  it("accounts for every API route", () => {
    expect(apiRoutes.filter((r) => !(r in API_ROUTE_PARITY))).toEqual([]);
  });

  it("has no stale table entries", () => {
    expect(Object.keys(SERVER_FN_PARITY).filter((fn) => !serverFns.includes(fn))).toEqual([]);
    expect(Object.keys(API_ROUTE_PARITY).filter((r) => !apiRoutes.includes(r))).toEqual([]);
  });

  it("maps only to registered tools", () => {
    const mapped = [...Object.values(SERVER_FN_PARITY), ...Object.values(API_ROUTE_PARITY)].map(toolOf).filter((t): t is string => t !== null);
    expect(mapped.filter((t) => !registered.has(t))).toEqual([]);
    expect(Object.keys(MCP_EXTRAS).filter((t) => !registered.has(t))).toEqual([]);
  });

  it("gives every exclusion a reason", () => {
    for (const p of [...Object.values(SERVER_FN_PARITY), ...Object.values(API_ROUTE_PARITY)]) {
      if ("excluded" in p) expect(p.excluded.length).toBeGreaterThan(10);
    }
  });
});
