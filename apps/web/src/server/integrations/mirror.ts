import { and, eq } from "drizzle-orm";
import { db } from "../db/client.ts";
import { integrationItems, notes, type Integration, type NoteKind } from "../db/schema.ts";
import { ownerAccess } from "../domain/access.ts";
import { captureNote, trashNote, updateNote } from "../domain/notes.ts";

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
      });
      await db()
        .insert(integrationItems)
        .values({ integrationId: this.integration.id, externalId: item.externalId, noteId: note.id, version: item.version })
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
