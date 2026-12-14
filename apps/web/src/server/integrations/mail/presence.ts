import type { NoteStatus } from "../../../shared/enums.ts";
import type { MailLocation, MailPresence } from "../types.ts";

/** What a mirror row records about its mail's place in the mailbox. */
export interface PresenceState {
  goneAt: number | null;
  sourceDeprecated: boolean;
}

export interface PresenceChange {
  item: Partial<PresenceState> & { checkedAt: number; locator?: Record<string, unknown> };
  /** What happens to the note: deprecated because its mail is gone, or restored because it came back. */
  note: "deprecate" | "restore" | null;
  /** The page that opens the mail now, when the mailbox says where it is. */
  at: MailLocation | null;
}

/**
 * Applies one presence check to a mirrored mail. Pure, so every path through it is tested. `noteStatus` is null for a
 * note in the trash, which a check never touches. Only a deprecation this mirror made is ever undone, so a note the
 * owner deprecated stays deprecated when its mail turns up again.
 */
export function presenceChange(state: PresenceState, noteStatus: NoteStatus | null, presence: MailPresence, now: number): PresenceChange {
  if (presence.state === "unknown") return { item: { checkedAt: now }, note: null, at: null };
  if (presence.state === "gone") {
    // Only when the mail first goes missing: a note the owner made canonical again afterwards stays canonical.
    const deprecate = state.goneAt === null && noteStatus === "canonical";
    return {
      item: { checkedAt: now, goneAt: state.goneAt ?? now, sourceDeprecated: state.sourceDeprecated || deprecate },
      note: deprecate ? "deprecate" : null,
      at: null,
    };
  }
  const restore = state.sourceDeprecated && noteStatus === "deprecated";
  return {
    item: { checkedAt: now, goneAt: null, sourceDeprecated: false, locator: presence.at.locator },
    note: restore ? "restore" : null,
    at: presence.at,
  };
}
