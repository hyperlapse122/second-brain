import * as Crypto from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import * as SQLite from "expo-sqlite";
import { captureRequest } from "../core/capture-request";
import { captureFileBody } from "../core/multipart";
import { createSender, transition, type OutboxBody, type OutboxItem } from "../core/outbox";
import { api } from "./api";
import { sessions, sessionStore, usable } from "./session";
import { createStore } from "./store";
import { prefsStore } from "./prefs";
import { refreshNotes } from "./query";

const outboxDirectory = new Directory(Paths.document, "outbox");
outboxDirectory.create({ intermediates: true, idempotent: true });

/** Where an item's file is, whatever the file was called. */
export const outboxFile = (key: string) => new File(outboxDirectory, key);

interface Row {
  key: string;
  at: string;
  origin: string | null;
  workspace: string | null;
  source: string;
  body: string;
  state: string;
  attempts: number;
  refusals: number;
  notBefore: number;
}

const db = SQLite.openDatabaseSync("outbox.db");
db.execSync(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS outbox (
    key TEXT PRIMARY KEY NOT NULL, at TEXT NOT NULL, origin TEXT, workspace TEXT, source TEXT NOT NULL,
    body TEXT NOT NULL, state TEXT NOT NULL, attempts INTEGER NOT NULL, refusals INTEGER NOT NULL,
    notBefore INTEGER NOT NULL
  );
`);

const read = (): OutboxItem[] =>
  db
    .getAllSync<Row>("SELECT * FROM outbox ORDER BY at, key")
    .map((row) => ({ ...row, body: JSON.parse(row.body) as OutboxBody, state: JSON.parse(row.state) as OutboxItem["state"] }));

export const outboxStore = createStore<OutboxItem[]>([]);

const changed = () => outboxStore.set(read());

function put(item: OutboxItem): void {
  db.runSync(
    "UPDATE outbox SET origin = ?, workspace = ?, state = ?, attempts = ?, refusals = ?, notBefore = ? WHERE key = ?",
    item.origin,
    item.workspace,
    JSON.stringify(item.state),
    item.attempts,
    item.refusals,
    item.notBefore,
    item.key,
  );
  changed();
}

/** Adds an item once: the same key again changes nothing. Its row is committed when this returns. */
export function insert(item: OutboxItem): void {
  db.runSync(
    "INSERT OR IGNORE INTO outbox (key, at, origin, workspace, source, body, state, attempts, refusals, notBefore) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    item.key,
    item.at,
    item.origin,
    item.workspace,
    item.source,
    JSON.stringify(item.body),
    JSON.stringify(item.state),
    item.attempts,
    item.refusals,
    item.notBefore,
  );
  changed();
}

export function remove(key: string): void {
  db.runSync("DELETE FROM outbox WHERE key = ?", key);
  const file = outboxFile(key);
  if (file.exists) file.delete();
  changed();
}

// This runtime is new, so nothing is being sent: what was, was cut off.
for (const item of read()) put(transition(item, { type: "launched" })!);
changed();

async function sendItem(item: OutboxItem, origin: string): Promise<void> {
  const request = captureRequest(item);
  if (request.type === "text") {
    await api.capture(origin, request.json);
    return;
  }
  const bytes = await outboxFile(item.key).bytes();
  await api.captureFile(origin, captureFileBody(JSON.stringify(request.meta), { ...request.file, bytes }, `----brain-${item.key}`));
}

let timer: ReturnType<typeof setTimeout> | undefined;

export const drain = createSender({
  list: async () => read(),
  put: async (item) => put(item),
  remove: async (item) => remove(item.key),
  send: sendItem,
  sent: () => void refreshNotes(),
  async destination() {
    const session = await sessions.current();
    return session && { origin: session.origin, shareWorkspace: usable(prefsStore.get().shareWorkspace) };
  },
  schedule(ms, run) {
    clearTimeout(timer);
    timer = setTimeout(run, ms);
  },
  now: Date.now,
});

/** Records a note written in the app, then tries to send it. */
export function enqueueNote(note: { content: string; title?: string | undefined; workspace: string | null }): void {
  const session = sessionStore.get();
  insert({
    key: Crypto.randomUUID(),
    at: new Date().toISOString(),
    origin: session.status === "signedIn" ? session.origin : null,
    workspace: note.workspace,
    source: "mobile",
    body: { type: "text", content: note.content, title: note.title },
    state: { kind: "queued" },
    attempts: 0,
    refusals: 0,
    notBefore: 0,
  });
  void drain();
}

export function retry(key: string, type: "retry" | "retryInDefault" = "retry"): void {
  const item = read().find((candidate) => candidate.key === key);
  if (item) put(transition(item, { type })!);
  void drain();
}
