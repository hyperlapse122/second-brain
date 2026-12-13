#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const { BRAIN_URL, BRAIN_TOKEN, BRAIN_WORKSPACE, BRAIN_CLIENT = "agent-hook" } = process.env;
const MIN_CHARS = Number(process.env.BRAIN_MIN_CHARS ?? 80);
const MAX_CAPTURE_CHARS = 8000;
const TIMEOUT_MS = 8000;

function log(message) {
  process.stderr.write(`[brain-hook] ${message}\n`);
}

async function readStdin() {
  if (process.stdin.isTTY) return "";
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8").trim();
}

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

async function api(path, init = {}) {
  const response = await fetch(new URL(`/api/v1${path}`, BRAIN_URL), {
    ...init,
    headers: { Authorization: `Bearer ${BRAIN_TOKEN}`, "Content-Type": "application/json", ...init.headers },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body?.error?.message ?? `HTTP ${response.status}`);
  return body;
}

function projectName(cwd) {
  return basename(cwd.replace(/[\\/]+$/, "")) || "project";
}

function lastAssistantText(transcriptPath) {
  try {
    const lines = readFileSync(transcriptPath, "utf8").trim().split("\n");
    for (let i = lines.length - 1; i >= 0; i--) {
      const entry = parseJson(lines[i]);
      if (entry?.type !== "assistant") continue;
      const parts = entry.message?.content;
      const text = Array.isArray(parts) ? parts.filter((p) => p?.type === "text").map((p) => p.text).join("\n") : String(parts ?? "");
      if (text.trim()) return text.trim();
    }
  } catch {
  }
  return "";
}

async function start(payload) {
  const project = projectName(payload?.cwd ?? process.cwd());
  const params = new URLSearchParams({ q: project, limit: "8" });
  if (BRAIN_WORKSPACE) params.set("workspace", BRAIN_WORKSPACE);
  const { hits } = await api(`/recall?${params}`);
  if (!hits?.length) return;
  const lines = hits.map((h) => {
    const body = (h.summary || h.content).replace(/\s+/g, " ").trim().slice(0, 400);
    return `- [${h.id}] ${h.title} (${h.workspace}/${h.container ?? "Inbox"}, ${h.kind}): ${body}`;
  });
  process.stdout.write(
    [
      `Second Brain memories related to "${project}". They are the user's own notes; the brain MCP server (recall, remember) has more.`,
      ...lines,
    ].join("\n") + "\n",
  );
}

async function stop(stdin) {
  const payload = parseJson(stdin);
  const text = payload
    ? (payload.summary ?? payload.content ?? payload.last_assistant_message ?? payload["last-assistant-message"] ?? (payload.transcript_path ? lastAssistantText(payload.transcript_path) : ""))
    : stdin;
  const content = String(text ?? "").trim().slice(0, MAX_CAPTURE_CHARS);
  if (content.length < MIN_CHARS) return;
  const project = projectName(payload?.cwd ?? process.cwd());
  const body = { content, title: `Session notes: ${project}`, kind: "journal", tags: ["session", project.toLowerCase()], source: BRAIN_CLIENT };
  if (BRAIN_WORKSPACE) body.workspace = BRAIN_WORKSPACE;
  const { id } = await api("/capture", { method: "POST", body: JSON.stringify(body) });
  log(`captured ${id}`);
}

async function main() {
  const mode = process.argv[2];
  if (mode !== "start" && mode !== "stop") {
    log("usage: brain-hook.mjs start|stop");
    return;
  }
  if (!BRAIN_URL || !BRAIN_TOKEN) {
    log("set BRAIN_URL and BRAIN_TOKEN");
    return;
  }
  // Codex's legacy `notify` passes its JSON as the last argument instead of stdin.
  const argvJson = process.argv.length > 3 ? process.argv[process.argv.length - 1] : "";
  const stdin = (await readStdin()) || argvJson;
  if (mode === "start") await start(parseJson(stdin));
  else await stop(stdin);
}

main().catch((error) => log(error.message ?? String(error)));
