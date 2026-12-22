import { ApiError, isRetryable, isSignedOut, toApiError, userMessage } from "./api-error";
import { oneAtATime } from "./one-at-a-time";

export type OutboxBody =
  | { type: "text"; content: string; title?: string | undefined; url?: string | undefined }
  /** The file itself is in the outbox directory under the item's key. */
  | { type: "file"; name: string; mimeType: string; size: number; content?: string | undefined; title?: string | undefined };

export type OutboxState =
  | { kind: "queued" }
  | { kind: "sending" }
  /** `workspaceRefused`: the item asked for a workspace the server refuses, so the default one may still take it. */
  | { kind: "failed"; message: string; retryable: boolean; workspaceRefused: boolean };

export interface OutboxItem {
  /** `once.key`: the server answers a second send of it with the note the first one made. */
  key: string;
  /** When the owner captured it, ISO 8601. */
  at: string;
  /** The server it was recorded for, the only one it is sent to. Null when recorded signed out. */
  origin: string | null;
  /** Workspace slug, or null for the grant's default. */
  workspace: string | null;
  source: string;
  body: OutboxBody;
  state: OutboxState;
  /** Failed sends, which set the delay before the next one. */
  attempts: number;
  /** Failures the server answered with "try again". Some repeat forever, as a file it cannot convert. */
  refusals: number;
  /** Not sent by itself before this, in milliseconds since the epoch. Only a server's "try again" sets it. */
  notBefore: number;
}

/** After this many the item waits for the owner, who can still retry or delete it. */
export const MAX_REFUSALS = 10;

export type OutboxEvent =
  | { type: "send" }
  | { type: "sent" }
  /** `answered` is true for a server error: being offline, 408, and 429 never count against the item. */
  | { type: "failed"; message: string; retryable: boolean; answered: boolean; workspaceRefused: boolean; now: number }
  /** The send stopped for a reason that is not the item's: it waits again. */
  | { type: "released" }
  | { type: "retry" }
  /** The owner gives up on the chosen workspace and takes the server's default. */
  | { type: "retryInDefault" }
  /** The app started. A `sending` item here means it died mid-send. */
  | { type: "launched" };

/** The one table of state changes. Null removes the item. An event a state does not take leaves the item as it is. */
export function transition(item: OutboxItem, event: OutboxEvent): OutboxItem | null {
  const to = (state: OutboxState, rest: Partial<Pick<OutboxItem, "attempts" | "refusals" | "notBefore" | "workspace">> = {}): OutboxItem => ({ ...item, state, ...rest });
  const { kind } = item.state;
  switch (event.type) {
    case "send":
      return isEligible(item) ? to({ kind: "sending" }) : item;
    case "sent":
      return kind === "sending" ? null : item;
    case "failed": {
      if (kind !== "sending") return item;
      const refusals = item.refusals + (event.answered ? 1 : 0);
      const retryable = event.retryable && refusals < MAX_REFUSALS;
      const notBefore = retryable && event.answered ? event.now + refusalBackoffMs(refusals) : 0;
      return to({ kind: "failed", message: event.message, retryable, workspaceRefused: event.workspaceRefused }, { attempts: item.attempts + 1, refusals, notBefore });
    }
    case "released":
      return kind === "sending" ? to({ kind: "queued" }) : item;
    case "launched":
      // Counted: a file too slow to finish before the system stops the app must not stay first in line.
      return kind === "sending" ? to({ kind: "queued" }, { attempts: item.attempts + 1 }) : item;
    case "retry":
      return kind === "failed" ? to({ kind: "queued" }, { attempts: 0, refusals: 0, notBefore: 0 }) : item;
    case "retryInDefault":
      return kind === "failed" ? to({ kind: "queued" }, { attempts: 0, refusals: 0, notBefore: 0, workspace: null }) : item;
  }
}

/** The server signed in to, and the workspace chosen there for shares. */
export interface Destination {
  origin: string;
  shareWorkspace: string | null;
}

const isShare = (item: OutboxItem): boolean => item.source.endsWith("-share");

/** An item recorded signed out belongs to the next server signed in to, and a share to the workspace chosen there. */
export const claim = (item: OutboxItem, { origin, shareWorkspace }: Destination): OutboxItem =>
  item.origin === null ? { ...item, origin, workspace: item.workspace ?? (isShare(item) ? shareWorkspace : null) } : item;

/** Waiting to be sent, now or after a delay. A permanent failure waits for the owner. */
export const isEligible = (item: OutboxItem): boolean => item.state.kind === "queued" || (item.state.kind === "failed" && item.state.retryable);

/** Fewest attempts first, then oldest, so an item that never gets an answer cannot hold back the rest. */
const inTurn = (a: OutboxItem, b: OutboxItem): number => a.attempts - b.attempts || a.at.localeCompare(b.at);

/** After no answer, a 408, or a 429. Opening the app or getting back online does not wait for it. */
export const backoffMs = (attempts: number): number => Math.min(2000 * 2 ** Math.max(attempts - 1, 0), 5 * 60_000);

/** After a server's "try again": from a minute to eight hours, so the last try comes more than a day after the first. */
export const refusalBackoffMs = (refusals: number): number => Math.min(60_000 * 3 ** Math.max(refusals - 1, 0), 8 * 3_600_000);

function refusalMessage(failure: ApiError, workspaceRefused: boolean): string {
  // A 403 can also mean the note was already saved and then moved out of this grant, so it is not sent again.
  if (failure.status === 403) return "보낼 권한이 없어요. 이미 저장한 뒤 다른 워크스페이스로 옮긴 노트일 수 있어요.";
  if (workspaceRefused) return "저장할 워크스페이스를 찾을 수 없어요.";
  return userMessage(failure);
}

export interface SenderDeps {
  list(): Promise<OutboxItem[]>;
  /** Writes what changes of an item that still exists. A deleted item stays deleted. */
  put(item: OutboxItem): Promise<void>;
  remove(item: OutboxItem): Promise<void>;
  /** Must fail with `signed_out` when the session is no longer for `origin`. */
  send(item: OutboxItem, origin: string): Promise<void>;
  /** An item is on the server and gone from here: the lists that show it are out of date. */
  sent(): void;
  /** Null while signed out. */
  destination(): Promise<Destination | null>;
  /** Runs `run` once after `ms`, replacing the run scheduled before. */
  schedule(ms: number, run: () => void): void;
  now(): number;
}

/** Sends one item at a time. */
export function createSender(deps: SenderDeps): () => Promise<void> {
  async function pass(): Promise<void> {
    const tried = new Set<string>();
    const listFor = async (destination: Destination) => {
      for (const item of await deps.list()) if (item.origin === null) await deps.put(claim(item, destination));
      return (await deps.list()).filter((item) => item.origin === destination.origin);
    };
    let destination: Destination | null;
    for (;;) {
      destination = await deps.destination();
      if (!destination) return;
      const [item] = (await listFor(destination)).filter((candidate) => !tried.has(candidate.key) && isEligible(candidate) && candidate.notBefore <= deps.now()).sort(inTurn);
      if (!item) break;
      tried.add(item.key);
      const sending = transition(item, { type: "send" })!;
      await deps.put(sending);
      try {
        await deps.send(sending, destination.origin);
      } catch (error) {
        const failure = toApiError(error);
        if (isSignedOut(failure)) {
          await deps.put(transition(sending, { type: "released" })!);
          return;
        }
        // Nobody chose a workspace for this share alone, and a 404 saved nothing: the default takes it.
        if (failure.status === 404 && sending.workspace !== null && isShare(sending)) {
          await deps.put({ ...transition(sending, { type: "released" })!, workspace: null });
          tried.delete(sending.key);
          continue;
        }
        // The API client throws only ApiError. Anything else is this device's (a file gone from disk) and is permanent.
        const local = !(error instanceof ApiError);
        const retryable = !local && isRetryable(failure);
        // A capture finds nothing only when its workspace is gone, and may not write where the grant does not reach.
        const workspaceRefused = sending.workspace !== null && (failure.status === 403 || failure.status === 404);
        const message = local ? "기기에 저장해 둔 내용을 읽지 못했어요." : refusalMessage(failure, workspaceRefused);
        const answered = retryable && failure.status !== null && failure.status >= 500;
        await deps.put(transition(sending, { type: "failed", message, retryable, answered, workspaceRefused, now: deps.now() })!);
        // With no answer at all, the others would most likely fail the same way. The next pass starts with them.
        if (failure.status === null && retryable) break;
        continue;
      }
      await deps.remove(sending);
      deps.sent();
    }
    const waiting = (await listFor(destination)).filter((item) => item.state.kind === "failed" && item.state.retryable);
    const waits = waiting.map((item) => (item.notBefore > 0 ? Math.max(item.notBefore - deps.now(), 0) : backoffMs(item.attempts)));
    if (waits.length > 0) deps.schedule(Math.min(...waits), () => void drain());
  }

  const drain = oneAtATime(pass);
  return drain;
}
