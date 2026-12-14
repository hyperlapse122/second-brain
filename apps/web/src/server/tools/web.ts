import { env } from "cloudflare:workers";
import { toolDefinition } from "@tanstack/ai";
import { z } from "zod";
import type { CollectedSource } from "./sources.ts";

const PAGE_CHARS = 20_000;
const FETCH_TIMEOUT_MS = 20_000;

const URL_PATTERN = /\bhttps?:\/\/[^\s<>"'`)\]]+/gi;
// A bare domain such as "developers.cloudflare.com" or "example.co.kr". The TLD needs two letters.
const HOST_PATTERN = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b/gi;
const BLOCKED_HOST = /^(localhost|.*\.local|.*\.internal|.*\.localhost)$|^\d+\.\d+\.\d+\.\d+$|^\[/;

/**
 * What the owner's text names. A full URL allows only itself. A bare site name ("cloudflare.com") allows that host's
 * pages, but no query strings, so a page cannot smuggle data out through a URL it builds.
 */
export interface Mentions {
  urls: Set<string>;
  hosts: Set<string>;
}

export function findMentions(texts: readonly string[]): Mentions {
  const urls = new Set<string>();
  const hosts = new Set<string>();
  for (const text of texts) {
    for (const raw of text.match(URL_PATTERN) ?? []) {
      const url = parseWebUrl(raw.replace(/[.,;:!?]+$/, ""));
      if (url) urls.add(url.href);
    }
    for (const host of text.replace(URL_PATTERN, " ").match(HOST_PATTERN) ?? []) {
      const lower = host.toLowerCase();
      // File names such as "notes.md" and "schema.ts" look like hosts; their TLDs are also ccTLDs, so a site there is missed.
      if (/\.(md|ts|tsx|js|json|txt|png|jpe?g|gif|pdf|zip|sql|yaml|yml|toml|lock|sh|py|rs|go)$/.test(lower)) continue;
      if (!BLOCKED_HOST.test(lower)) hosts.add(lower.replace(/^www\./, ""));
    }
  }
  return { urls, hosts };
}

export function hasMentions(m: Mentions): boolean {
  return m.urls.size > 0 || m.hosts.size > 0;
}

function parseWebUrl(raw: string): URL | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (BLOCKED_HOST.test(url.hostname) || url.username || url.password) return null;
    url.hash = "";
    return url;
  } catch {
    return null;
  }
}

/** `exactOnly` drops site-wide reach, for runs that already hold private data from an MCP tool. */
export function allowedUrl(m: Mentions, raw: string, { exactOnly = false } = {}): URL | null {
  const url = parseWebUrl(raw.includes("://") ? raw : `https://${raw}`);
  if (!url) return null;
  if (m.urls.has(url.href)) return url;
  if (exactOnly || url.search) return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  return m.hosts.has(host) ? url : null;
}

export function hasBrowser(): boolean {
  return typeof env.BROWSER?.quickAction === "function";
}

export interface Page {
  url: string;
  title: string;
  markdown: string;
}

export async function fetchPage(url: URL): Promise<Page> {
  const response = await env.BROWSER.quickAction("markdown", {
    url: url.href,
    gotoOptions: { waitUntil: "networkidle2", timeout: FETCH_TIMEOUT_MS },
    rejectResourceTypes: ["image", "media", "font", "stylesheet"],
  });
  const body = (await response.json()) as
    | { success: true; result: string; meta?: { title?: string; status?: number; finalUrl?: string } }
    | { success: false; errors?: Array<{ message: string }> };
  if (!body.success) throw new Error(body.errors?.map((e) => e.message).join("; ") || `Browser Run returned ${response.status}`);
  const status = body.meta?.status ?? 200;
  if (status >= 400) throw new Error(`The page answered HTTP ${status}`);
  return { url: body.meta?.finalUrl ?? url.href, title: body.meta?.title ?? "", markdown: body.result.trim() };
}

/** `fetch_page` for one agent run. It records every page it reads through `collect`. */
export function fetchPageTool(
  mentions: Mentions,
  collect: (source: CollectedSource) => void,
  { exactOnly, maxPages = 3 }: { exactOnly: () => boolean; maxPages?: number },
) {
  let fetched = 0;
  return toolDefinition({
    name: "fetch_page",
    description:
      "Open a web page in a real browser and return its text as Markdown. Only URLs or sites that the owner's text names are reachable.",
    inputSchema: z.object({ url: z.string().min(4).max(2000).describe("The page URL, or a site the text names, such as example.com") }),
  }).server(async ({ url: raw }) => {
    const url = allowedUrl(mentions, raw, { exactOnly: exactOnly() });
    if (!url) return { error: "Only URLs the owner wrote, or pages without a query on sites the owner named, can be opened." };
    if (fetched >= maxPages) return { error: `This run already opened ${maxPages} pages.` };
    fetched++;
    try {
      const page = await fetchPage(url);
      const content = page.markdown.slice(0, PAGE_CHARS);
      collect({ ref: page.url, via: "web", url: page.url, title: page.title, content });
      return { url: page.url, title: page.title, markdown: content, truncated: page.markdown.length > PAGE_CHARS };
    } catch (error) {
      return { error: `Could not open ${url.href}: ${error instanceof Error ? error.message : String(error)}` };
    }
  });
}
