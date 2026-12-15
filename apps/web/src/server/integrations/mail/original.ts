import { eq } from "drizzle-orm";
import { isMailSource } from "../../../shared/enums.ts";
import { db } from "../../db/client.ts";
import { integrationItems, integrations, notes } from "../../db/schema.ts";
import { openMailSource } from "../service.ts";
import { mailContext } from "./context.ts";
import { renderOriginal } from "./pipeline.ts";
import { readMailPolicy } from "./policy.ts";

/**
 * A mail note's original as its mailbox has it now. `gone`: the mailbox no longer has the mail. `unavailable`: it
 * could not be checked (the integration is paused or signed out, or the mail cannot be told apart from gone).
 */
export type MailOriginalResult = { state: "found"; text: string; url: string | null } | { state: "gone" } | { state: "unavailable"; reason: string };

/**
 * Reads the mail a note was made from out of its mailbox and renders it whole, attachments included. Returns null for
 * a note no mailbox stands behind. It changes nothing: a sync's deletion check is what deprecates or restores a note.
 * Throws when the mailbox cannot be reached.
 */
export async function readMailOriginal(noteId: string): Promise<MailOriginalResult | null> {
  const found = await db()
    .select({ item: integrationItems, integration: integrations, source: notes.source })
    .from(integrationItems)
    .innerJoin(integrations, eq(integrations.id, integrationItems.integrationId))
    .innerJoin(notes, eq(notes.id, integrationItems.noteId))
    .where(eq(integrationItems.noteId, noteId))
    .get();
  // The note's own source decides: a Microsoft 365 row also mirrors Teams chats, which no mailbox stands behind.
  if (!found || !isMailSource(found.source)) return null;
  const { item, integration } = found;
  if (integration.status === "paused" || integration.status === "signin") {
    return { state: "unavailable", reason: integration.status === "paused" ? "the mail integration is paused" : "the mail integration needs its owner to sign in again" };
  }
  const source = await openMailSource(integration);
  if (!source) return null;
  try {
    const presence = await source.locate({ externalId: item.externalId, locator: item.locator });
    if (presence.state === "gone") return { state: "gone" };
    if (presence.state === "unknown") return { state: "unavailable", reason: "the mailbox could not tell where this email is" };
    const mail = await source.read(presence.at);
    if (!mail) return { state: "unavailable", reason: "the email moved while it was being read" };
    const text = await renderOriginal(mail, mailContext(integration.workspaceId, readMailPolicy(integration.config)));
    return { state: "found", text, url: presence.at.url };
  } finally {
    await source.close();
  }
}
