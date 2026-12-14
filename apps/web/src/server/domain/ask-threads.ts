import { desc, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { askMessages, askThreads } from "../db/schema.ts";
import { assertOwnerSession, type Access } from "./access.ts";

const LIST_LIMIT = 50;

export interface AskThreadRow {
  id: string;
  title: string;
  updatedAt: number;
}

/** Recent Ask conversations, newest first. */
export async function listAskThreads(access: Access): Promise<AskThreadRow[]> {
  assertOwnerSession(access, "list ask threads");
  return db()
    .select({ id: askThreads.id, title: askThreads.title, updatedAt: askThreads.updatedAt })
    .from(askThreads)
    .orderBy(desc(askThreads.updatedAt))
    .limit(LIST_LIMIT);
}

/** Drops one conversation and its transcript. Deleting an id that is not there is fine. */
export async function deleteAskThread(access: Access, id: string): Promise<void> {
  assertOwnerSession(access, "delete an ask thread");
  const database = db();
  await database.batch([
    database.delete(askMessages).where(eq(askMessages.threadId, id)),
    database.delete(askThreads).where(eq(askThreads.id, id)),
  ]);
}
