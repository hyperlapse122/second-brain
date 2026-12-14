import { defineAIPersistence, type ChatTranscriptPersistence } from "@tanstack/ai-persistence";
import type { ModelMessage } from "@tanstack/ai";
import type { BatchItem } from "drizzle-orm/batch";
import { and, asc, eq, gte } from "drizzle-orm";
import { db } from "../db/client.ts";
import { askMessages, askThreads } from "../db/schema.ts";
import { titleFromMessages } from "./ask-title.ts";
import { withoutPendingToolCall } from "./ask-transcript.ts";

/** Our own ceiling: 50 statements per `db.batch` keeps a long transcript off the D1 statement size and time limits. */
const STATEMENTS_PER_BATCH = 50;

type Statement = BatchItem<"sqlite">;

/** Yields non-empty chunks, the shape `db.batch` accepts. */
function* batches<T>(items: ReadonlyArray<T>, size: number): Generator<[T, ...Array<T>]> {
  for (let start = 0; start < items.length; start += size) {
    const [head, ...rest] = items.slice(start, start + size);
    if (head !== undefined) yield [head, ...rest];
  }
}

async function writeThread(threadId: string, messages: ReadonlyArray<ModelMessage>): Promise<void> {
  const database = db();
  const at = Date.now();
  // Store only what the next turn can replay: an unanswered tool call would be rejected by the provider.
  const kept = withoutPendingToolCall(messages);
  const title = titleFromMessages(kept);
  const statements: Array<Statement> = [
    database
      .insert(askThreads)
      .values({ id: threadId, title, createdAt: at, updatedAt: at })
      // A write upsert must not blank a title the first question already gave the thread.
      .onConflictDoUpdate({ target: askThreads.id, set: title ? { title, updatedAt: at } : { updatedAt: at } }),
  ];
  kept.forEach((message, seq) => {
    statements.push(
      database
        .insert(askMessages)
        .values({ threadId, seq, message })
        .onConflictDoUpdate({ target: [askMessages.threadId, askMessages.seq], set: { message } }),
    );
  });
  // saveThread is a full replace, so rows past the new end belong to a longer earlier transcript.
  statements.push(
    database
      .delete(askMessages)
      .where(and(eq(askMessages.threadId, threadId), gte(askMessages.seq, kept.length))),
  );
  for (const batch of batches(statements, STATEMENTS_PER_BATCH)) await database.batch(batch);
}

/** Ask transcripts in D1. Built per request, because the D1 binding does not exist at module scope. */
export function askPersistence(): ChatTranscriptPersistence {
  return defineAIPersistence({
    stores: {
      messages: {
        async loadThread(threadId) {
          const rows = await db()
            .select({ message: askMessages.message })
            .from(askMessages)
            .where(eq(askMessages.threadId, threadId))
            .orderBy(asc(askMessages.seq));
          // An unknown thread is [], never null.
          return rows.map((row) => row.message);
        },
        saveThread: writeThread,
      },
    },
  });
}
