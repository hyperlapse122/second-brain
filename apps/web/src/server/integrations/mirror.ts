import { and, asc, eq, inArray, isNull, like, lt, or } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrationItems, notes, type Integration, type NoteKind } from "../db/schema.ts";
import { ownerAccess } from "../domain/access.ts";
import { captureNote, trashNote, updateNote, writeNote } from "../domain/notes.ts";
import { presenceChange } from "./mail/presence.ts";
import { IDS_PER_QUERY, type MailPresence, type MailRef } from "./types.ts";

export interface MirrorItem {
  externalId: string;
  version: string;
  title: string;
  content: string;
  kind?: NoteKind;
  dueAt?: number | null;
  externalUrl?: string | null;
  tags?: string[];
  createdAt?: number;
  /** Where the source keeps the original, so it can be read again later. */
  locator?: Record<string, unknown>;
  /** The whole text behind a summarized note; enrichment reads it now instead of fetching it again. Never stored. */
  original?: string;
}

/** How often a mail already found gone is looked for again. */
const GONE_RECHECK_MS = 7 * 86_400_000;

export type MirrorResult = "created" | "updated" | "unchanged" | "tombstone";

/**
 * The notes one integration keeps in step with its source. A row can feed several sources (a Microsoft 365 sign-in
 * reads mail and Teams chats), so each mirror writes the note `source` it was made for, and a mail deletion check sees
 * only that source's notes. External ids never collide across the sources of one row.
 */
export class Mirror {
  private readonly access;

  constructor(
    private readonly integration: Pick<Integration, "id" | "provider" | "workspaceId" | "containerId">,
    private readonly source: string = integration.provider,
  ) {
    this.access = ownerAccess("system", integration.provider);
  }

  /** The same integration's mirror for another of its sources, such as `teams` on a Microsoft 365 row. */
  forSource(source: string): Mirror {
    return new Mirror(this.integration, source);
  }

  async all(): Promise<Map<string, { noteId: string; version: string }>> {
    const rows = await db().select().from(integrationItems).where(eq(integrationItems.integrationId, this.integration.id));
    return new Map(rows.map((r) => [r.externalId, { noteId: r.noteId, version: r.version }]));
  }

  async has(externalId: string): Promise<boolean> {
    return Boolean(await this.find(externalId));
  }

  /** The version last mirrored, so a source can skip costly work (a summary) on an item that did not change. */
  async version(externalId: string): Promise<string | null> {
    return (await this.find(externalId))?.version ?? null;
  }

  /** The versions last mirrored for these items, read in as few queries as D1's parameter limit allows. Items never mirrored are absent. */
  async versions(externalIds: readonly string[]): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (let i = 0; i < externalIds.length; i += IDS_PER_QUERY) {
      const rows = await db()
        .select({ externalId: integrationItems.externalId, version: integrationItems.version })
        .from(integrationItems)
        .where(and(eq(integrationItems.integrationId, this.integration.id), inArray(integrationItems.externalId, externalIds.slice(i, i + IDS_PER_QUERY))));
      for (const row of rows) found.set(row.externalId, row.version);
    }
    return found;
  }

  /** Up to `limit` items stored under a version that starts with `prefix`, least recently checked first, in one query. */
  async versionsStartingWith(prefix: string, limit: number): Promise<Map<string, string>> {
    const rows = await db()
      .select({ externalId: integrationItems.externalId, version: integrationItems.version })
      .from(integrationItems)
      .where(and(eq(integrationItems.integrationId, this.integration.id), like(integrationItems.version, `${prefix}%`)))
      .orderBy(asc(integrationItems.checkedAt))
      .limit(limit);
    return new Map(rows.map((row) => [row.externalId, row.version]));
  }

  private find(externalId: string) {
    return db()
      .select()
      .from(integrationItems)
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)))
      .get();
  }

  async upsert(item: MirrorItem, now = Date.now()): Promise<MirrorResult> {
    const existing = await this.find(item.externalId);
    if (existing?.version === item.version) return "unchanged";
    if (!existing) {
      const note = await captureNote(this.access, {
        title: item.title,
        content: item.content,
        workspace: this.integration.workspaceId,
        container: this.integration.containerId ?? undefined,
        kind: item.kind,
        tags: item.tags,
        dueAt: item.dueAt,
        source: this.source,
        externalUrl: item.externalUrl,
        createdAt: item.createdAt,
        original: item.original,
      });
      await db()
        .insert(integrationItems)
        .values({ integrationId: this.integration.id, externalId: item.externalId, noteId: note.id, version: item.version, locator: item.locator ?? null, checkedAt: now })
        .onConflictDoNothing();
      if (item.dueAt != null && item.dueAt < now) await db().update(notes).set({ remindedAt: now }).where(eq(notes.id, note.id));
      return "created";
    }
    const note = await db().select().from(notes).where(eq(notes.id, existing.noteId)).get();
    let result: MirrorResult = "tombstone";
    if (note && !note.deletedAt) {
      await updateNote(this.access, note.id, { title: item.title, content: item.content, dueAt: item.dueAt });
      if (item.dueAt != null && item.dueAt !== note.dueAt) {
        await db().update(notes).set({ remindedAt: item.dueAt < now ? now : null }).where(eq(notes.id, note.id));
      }
      result = "updated";
    }
    await this.setVersion(item.externalId, item.version, now);
    return result;
  }

  /** Records a version without touching the note, as when a read failed and the note keeps the text it had. */
  async setVersion(externalId: string, version: string, now = Date.now()) {
    await db()
      .update(integrationItems)
      .set({ version, checkedAt: now })
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)));
  }

  /**
   * The mirrored mails that have gone longest without a check, never-checked ones first. A gone mail costs a search of
   * every folder, so it comes back only once a week, which is still enough to notice a restored mail.
   */
  async stalest(limit: number, now = Date.now()): Promise<MailRef[]> {
    return db()
      .select({ externalId: integrationItems.externalId, locator: integrationItems.locator })
      .from(integrationItems)
      .innerJoin(notes, eq(notes.id, integrationItems.noteId))
      .where(
        and(
          eq(integrationItems.integrationId, this.integration.id),
          eq(notes.source, this.source),
          or(isNull(integrationItems.goneAt), lt(integrationItems.checkedAt, now - GONE_RECHECK_MS)),
        ),
      )
      .orderBy(asc(integrationItems.checkedAt))
      .limit(limit);
  }

  /**
   * Records one presence check: the mail's new place and link, or that it is gone, deprecating its note; a mail that
   * comes back restores a note this mirror deprecated. The note is written before the row. A run that fails in between
   * leaves the note deprecated but the row unmarked, so a later return of the mail will not restore that note.
   */
  async recordPresence(externalId: string, presence: MailPresence, now = Date.now()): Promise<void> {
    const existing = await this.find(externalId);
    if (!existing) return;
    const note = await db().select().from(notes).where(eq(notes.id, existing.noteId)).get();
    const live = note && !note.deletedAt ? note : null;
    const change = presenceChange(existing, live?.status ?? null, presence, now);
    if (live && change.at?.url && change.at.url !== live.externalUrl) {
      await db().update(notes).set({ externalUrl: change.at.url }).where(eq(notes.id, live.id));
    }
    if (live && change.note) {
      await writeNote(this.access, live, { status: change.note === "deprecate" ? "deprecated" : "canonical" }, change.note === "deprecate" ? "source-deleted" : "source-restored");
    }
    await db()
      .update(integrationItems)
      .set(change.item)
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)));
  }

  /** Records that the source still lists these items, without touching their notes. */
  async touch(externalIds: readonly string[], now = Date.now()): Promise<void> {
    for (let i = 0; i < externalIds.length; i += IDS_PER_QUERY) {
      await db()
        .update(integrationItems)
        .set({ checkedAt: now })
        .where(and(eq(integrationItems.integrationId, this.integration.id), inArray(integrationItems.externalId, externalIds.slice(i, i + IDS_PER_QUERY))));
    }
  }

  /** Up to `limit` items that have not been touched since `since`: what a full listing no longer shows. */
  async unseenSince(since: number, limit: number): Promise<string[]> {
    const rows = await db()
      .select({ externalId: integrationItems.externalId })
      .from(integrationItems)
      .where(and(eq(integrationItems.integrationId, this.integration.id), or(isNull(integrationItems.checkedAt), lt(integrationItems.checkedAt, since))))
      .limit(limit);
    return rows.map((r) => r.externalId);
  }

  async remove(externalId: string): Promise<boolean> {
    const existing = await this.find(externalId);
    if (!existing) return false;
    const note = await db().select({ deletedAt: notes.deletedAt }).from(notes).where(eq(notes.id, existing.noteId)).get();
    if (note && !note.deletedAt) await trashNote(this.access, existing.noteId);
    await db()
      .delete(integrationItems)
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)));
    return true;
  }
}
