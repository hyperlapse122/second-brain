import { MAX_ITEMS_PER_RUN } from "./types.ts";

/**
 * Worst-case D1 queries of the pieces a sync is built from, counted from the code and held by `query-cost.test.ts`,
 * which runs the real code and fails when one of these is too low. A provider's `maxQueries` is a sum of these.
 */
export const QUERIES = {
  /** `runSync` around the provider: load the row, stamp the attempt, write the outcome or the error status. */
  run: 3,
  /** `patchIntegrationSecret` or `rotateAccountSecret` after a token refresh: up to 5 compare-and-swap attempts of a read and a write. */
  secretRotation: 10,
  /** One `saveCursor`; `itemProgress` saves twice around each item. */
  cursorSave: 1,
  /** `Mirror.all`, `stalest`, or a `find`: one select. */
  read: 1,
  /**
   * Enrichment a note write schedules with `waitUntil`. It lands after a provider's check, in the same invocation:
   * load the note, the containers, the pending proposals, the related-note lookup and link refresh, the result write.
   * Notes a sync writes are never trusted with tools, so no source rows are written.
   */
  enrichment: 7,
  /** `Mirror.upsert` of a new item: find, `captureNote` (workspace, container, note and event batch), item insert, past-due mark. */
  created: 6 + 7,
  /** `Mirror.upsert` of a changed item: find, note read, `updateNote` (batch), due mark, version write. */
  updated: 8 + 7,
  /** `Mirror.upsert` that finds its note gone or trashed: find, note read, version write. It still counts as an item. */
  tombstone: 3,
  /** `Mirror.remove`: find, note read, `trashNote`, item delete. */
  removed: 6,
  /** `Mirror.recordPresence`, including a restore of a deprecated note. */
  presence: 7,
} as const;

/** The worst `Mirror.upsert`; every item a run writes may be an update. */
export const UPSERT = Math.max(QUERIES.created, QUERIES.updated, QUERIES.tombstone);

/** A run that writes at most `MAX_ITEMS_PER_RUN` items and removes at most `removals` (iCal, Notion, Outlook calendar). */
export const itemsAndRemovals = (removals: number) => MAX_ITEMS_PER_RUN * UPSERT + removals * QUERIES.removed;

/** `openMip` for a protected mail, once per sync: the signed-in row lookup, and the token it may rotate. */
const MIP_QUERIES = QUERIES.read + QUERIES.secretRotation;

/** Mirrored mails a sync run checks for deletion (`PROBE_PER_RUN` in mail/sync.ts). */
const PROBES = 20;

/**
 * The mail half of a mailbox sync: per new mail the id check, two cursor saves and the note; then the deletion check
 * (one `stalest` and `PROBES` presence records), and the MIP session a protected mail opens once.
 * 10 * (1 + 2 + 13) + 1 + 20 * 7 + 11 = 312.
 */
export const MAIL_QUERIES = MAX_ITEMS_PER_RUN * (QUERIES.read + 2 * QUERIES.cursorSave + QUERIES.created) + QUERIES.read + PROBES * QUERIES.presence + MIP_QUERIES;

/** The chat half of a Microsoft 365 sync: at most `MAX_ITEMS_PER_RUN` days, each two cursor saves, a version read and an upsert. 10 * (2 + 1 + 15) = 180. */
export const CHAT_QUERIES = MAX_ITEMS_PER_RUN * (2 * QUERIES.cursorSave + QUERIES.read + UPSERT);

/** The calendar half: the iCal-row check, the known items, then items and up to 10 removals. 1 + 1 + 150 + 60 = 212. */
export const CALENDAR_QUERIES = 2 * QUERIES.read + itemsAndRemovals(MAX_ITEMS_PER_RUN);
