import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrationItems, notes, type Integration, type NoteKind } from "../db/schema.ts";
import { ownerAccess } from "../domain/access.ts";
import { captureNote, trashNote, updateNote, writeNote } from "../domain/notes.ts";
import type { MailLocation, MailRef } from "./types.ts";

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

export type MirrorResult = "created" | "updated" | "unchanged" | "tombstone";

export class Mirror {
  private readonly access;

  constructor(private readonly integration: Pick<Integration, "id" | "provider" | "workspaceId" | "containerId">) {
    this.access = ownerAccess("system", integration.provider);
  }

  async all(): Promise<Map<string, { noteId: string; version: string }>> {
    const rows = await db().select().from(integrationItems).where(eq(integrationItems.integrationId, this.integration.id));
    return new Map(rows.map((r) => [r.externalId, { noteId: r.noteId, version: r.version }]));
  }

  async has(externalId: string): Promise<boolean> {
    return Boolean(await this.find(externalId));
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
        source: this.integration.provider,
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
    await this.setVersion(item.externalId, item.version);
    return result;
  }

  private async setVersion(externalId: string, version: string) {
    await db()
      .update(integrationItems)
      .set({ version })
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)));
  }

  /** The mirrored mails that have gone longest without a check, never-checked ones first. Mails already gone are left out. */
  async stalest(limit: number): Promise<MailRef[]> {
    return db()
      .select({ externalId: integrationItems.externalId, locator: integrationItems.locator })
      .from(integrationItems)
      .where(and(eq(integrationItems.integrationId, this.integration.id), isNull(integrationItems.goneAt)))
      .orderBy(asc(integrationItems.checkedAt))
      .limit(limit);
  }

  /**
   * Records that the source still has the item, where it is now, and the page that opens it. A note this mirror
   * deprecated because the item was gone comes back as canonical. Running it twice changes nothing more.
   */
  async markPresent(externalId: string, at: MailLocation, now = Date.now()): Promise<void> {
    const existing = await this.find(externalId);
    if (!existing) return;
    const note = await db().select().from(notes).where(eq(notes.id, existing.noteId)).get();
    if (note && !note.deletedAt) {
      if (at.url && at.url !== note.externalUrl) await db().update(notes).set({ externalUrl: at.url }).where(eq(notes.id, note.id));
      if (existing.goneAt && note.status === "deprecated") await writeNote(this.access, note, { status: "canonical" }, "source-restored");
    }
    // Cleared last: a run that fails above still sees the item as gone, and restores the note next time.
    await db()
      .update(integrationItems)
      .set({ locator: at.locator, checkedAt: now, goneAt: null })
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)));
  }

  /**
   * Records that the source no longer has the item, and deprecates its note: the summary stays, but the original it
   * points to is gone. The first check that saw it gone keeps its stamp, so a repeat changes nothing.
   */
  async markGone(externalId: string, now = Date.now()): Promise<void> {
    const existing = await this.find(externalId);
    if (!existing || existing.goneAt) return;
    const note = await db().select().from(notes).where(eq(notes.id, existing.noteId)).get();
    if (note && !note.deletedAt && note.status === "canonical") await writeNote(this.access, note, { status: "deprecated" }, "source-deleted");
    // Stamped last: a run that fails above leaves the item unmarked, so the next check deprecates the note again.
    await db()
      .update(integrationItems)
      .set({ checkedAt: now, goneAt: now })
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)));
  }

  /** Records a check that could not tell, so the item goes to the back of the queue instead of blocking it. */
  async markChecked(externalId: string, now = Date.now()): Promise<void> {
    await db()
      .update(integrationItems)
      .set({ checkedAt: now })
      .where(and(eq(integrationItems.integrationId, this.integration.id), eq(integrationItems.externalId, externalId)));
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
