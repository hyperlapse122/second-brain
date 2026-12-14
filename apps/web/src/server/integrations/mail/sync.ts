import type { Email } from "postal-mime";
import type { Mirror } from "../mirror.ts";
import type { MailLocation, MailPresence, MailSource } from "../types.ts";
import { captureMail, type MailContext } from "./pipeline.ts";

/**
 * Mirrored mails one sync run checks for deletion, oldest-checked first, so all are covered in turn. A mail found at
 * its stored place costs one search; one that moved costs a search per mailbox, so the batch stays small.
 */
export const PROBE_PER_RUN = 20;

/** Triages and summarizes one new mail, and mirrors it as a note that points back at `at`. False when triage drops it. */
export async function mirrorMail(mirror: Pick<Mirror, "upsert">, mail: Email, ctx: MailContext, { externalId, at, now }: { externalId: string; at: MailLocation; now: number }): Promise<boolean> {
  const capture = await captureMail(mail, ctx, { id: externalId, url: at.url });
  if (!capture) return false;
  await mirror.upsert({
    externalId,
    version: "1",
    title: capture.title,
    content: capture.content,
    original: capture.original,
    externalUrl: at.url,
    locator: at.locator,
    tags: capture.tags,
    createdAt: capture.sentAt && capture.sentAt <= now ? capture.sentAt : undefined,
  });
  return true;
}

/**
 * Checks the mirrored mails that have gone longest without a check against the mailbox and records each answer. A
 * session that throws (a timeout, a dropped connection, a lost sign-in) is not asked again: what it answers next
 * cannot be trusted. A failure here never fails the sync of new mail. Returns how many mails turned out to be gone.
 */
export async function reconcileMail(source: Pick<MailSource, "locate">, mirror: Pick<Mirror, "stalest" | "recordPresence">, now: number): Promise<number> {
  let gone = 0;
  try {
    for (const ref of await mirror.stalest(PROBE_PER_RUN, now)) {
      let presence: MailPresence;
      try {
        presence = await source.locate(ref);
      } catch (error) {
        console.error("mail deletion check stopped", error instanceof Error ? error.message : error);
        await mirror.recordPresence(ref.externalId, { state: "unknown" }, now);
        break;
      }
      await mirror.recordPresence(ref.externalId, presence, now);
      if (presence.state === "gone") gone++;
    }
  } catch (error) {
    console.error("mail deletion check failed", error instanceof Error ? error.message : error);
  }
  return gone;
}
