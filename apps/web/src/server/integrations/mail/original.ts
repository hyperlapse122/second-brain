import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { MAIL_PROVIDERS } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { integrationItems, integrations } from "../../db/schema.ts";
import type { Access } from "../../domain/access.ts";
import { loadNote } from "../../domain/notes.ts";
import { decryptString } from "../../lib/crypto.ts";
import { Mirror } from "../mirror.ts";
import { loadProvider } from "../registry.ts";
import { patchIntegrationSecret } from "../secret.ts";
import { mailContext } from "./context.ts";
import { renderOriginal } from "./pipeline.ts";
import { readMailPolicy } from "./policy.ts";

/** A mail note's original, read again from its mailbox. `gone` means the mailbox no longer has it. */
export type MailOriginalResult = { state: "found"; text: string; url: string | null } | { state: "gone" };

/**
 * Reads the mail a note was made from out of its mailbox and renders it whole, attachments included. Returns null
 * for a note no mailbox stands behind. Reading also brings the mirror up to date: a mail that is gone deprecates its
 * note, and a mail found elsewhere (moved, or restored from the trash) gets its new locator and link.
 * Throws when the mailbox cannot be reached; the caller decides whether that matters.
 */
export async function readMailOriginal(noteId: string): Promise<MailOriginalResult | null> {
  const found = await db()
    .select({ item: integrationItems, integration: integrations })
    .from(integrationItems)
    .innerJoin(integrations, eq(integrations.id, integrationItems.integrationId))
    .where(eq(integrationItems.noteId, noteId))
    .get();
  if (!found || !MAIL_PROVIDERS.has(found.integration.provider)) return null;
  const { item, integration } = found;
  const provider = await loadProvider(integration.provider);
  if (!provider.openMailSource) return null;
  const source = await provider.openMailSource({
    integration,
    secret: integration.secretEnc ? await decryptString(env.ENCRYPTION_KEY, integration.secretEnc) : "",
    config: integration.config,
    patchSecret: (change) => patchIntegrationSecret(integration.id, change),
  });
  try {
    const mirror = new Mirror(integration);
    const read = await source.read({ externalId: item.externalId, locator: item.locator });
    if (!read) {
      await mirror.markGone(item.externalId);
      return { state: "gone" };
    }
    await mirror.markPresent(item.externalId, read.at);
    const text = await renderOriginal(read.mail, mailContext(integration.workspaceId, readMailPolicy(integration.config)));
    return { state: "found", text, url: read.at.url };
  } finally {
    await source.close();
  }
}

/** How much of an original one read returns. A longer mail is read in windows, so nothing is ever cut off for good. */
export const ORIGINAL_WINDOW_CHARS = 30_000;

/** One window of a note's original, as a reader (Ask, MCP) gets it. */
export type OriginalWindow =
  | { state: "found"; text: string; offset: number; total: number; nextOffset: number | null; url: string | null }
  | { state: "gone" }
  /** The note is not a mirrored mail. */
  | { state: "none" };

/** A window of the mail behind a note, for a caller that may read the note. */
export async function readNoteOriginal(access: Access, id: string, { offset = 0, limit = ORIGINAL_WINDOW_CHARS }: { offset?: number; limit?: number } = {}): Promise<OriginalWindow> {
  await loadNote(access, id);
  const read = await readMailOriginal(id);
  if (!read) return { state: "none" };
  if (read.state === "gone") return read;
  const start = Math.max(0, Math.min(offset, read.text.length));
  const end = Math.min(read.text.length, start + limit);
  return { state: "found", text: read.text.slice(start, end), offset: start, total: read.text.length, nextOffset: end < read.text.length ? end : null, url: read.url };
}
