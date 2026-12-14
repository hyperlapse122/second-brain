import type { Mirror } from "../mirror.ts";
import type { MailSource } from "../types.ts";

/** Mails one sync run checks for deletion. Each check is cheap, and the oldest-checked go first, so all are covered in turn. */
export const PROBE_PER_RUN = 20;

type ProbeMirror = Pick<Mirror, "stalest" | "markPresent" | "markGone" | "markChecked">;

/**
 * Checks the mirrored mails that have gone longest without a check against the mailbox: a mail it no longer has
 * deprecates its note, and a mail that moved gets its new place. A failure here never fails the sync of new mail.
 * Returns how many mails turned out to be gone.
 */
export async function reconcileMail(source: MailSource, mirror: ProbeMirror, now: number): Promise<number> {
  try {
    const refs = await mirror.stalest(PROBE_PER_RUN);
    if (refs.length === 0) return 0;
    const seen = await source.probe(refs);
    let gone = 0;
    for (const ref of refs) {
      const at = seen.get(ref.externalId);
      if (at === undefined) await mirror.markChecked(ref.externalId, now);
      else if (at === null) {
        await mirror.markGone(ref.externalId, now);
        gone++;
      } else await mirror.markPresent(ref.externalId, at, now);
    }
    return gone;
  } catch (error) {
    console.error("mail deletion check failed", error instanceof Error ? error.message : error);
    return 0;
  }
}
