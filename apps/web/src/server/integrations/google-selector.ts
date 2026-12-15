import type { DriveSource } from "../../shared/drive.ts";
import { DriveError, type DriveClient, type DriveFile } from "./google-drive.ts";

/** Folders one run looks up while walking a file's ancestors. A file whose walk would pass this is not yet known and waits for the next run. */
export const MAX_FOLDER_LOOKUPS_PER_RUN = 100;
/** Folders above a file the selector walks before it gives up; Drive has no cycles, so this only bounds a deep tree. */
const MAX_FOLDER_DEPTH = 30;

/** Whether a file belongs to the row. `unknown` means the run's folder lookups ran out before the walk finished, which must never count as `no`. */
export type Match = "yes" | "no" | "unknown";

class LookupsSpent extends Error {}

/**
 * Which files a row's selectors cover, for a file the change feed or a sweep shows on its own (an import reads a
 * selector's files by listing them). Any one selector is enough. Folder selectors walk `parents`, once per folder per
 * run, within the run's lookup budget.
 */
export class Selector {
  private readonly folders: ReadonlySet<string>;
  private readonly drives: ReadonlySet<string>;
  private readonly parents = new Map<string, Promise<string[]>>();
  private lookupsLeft: number;

  constructor(
    private readonly sources: readonly DriveSource[],
    private readonly drive: Pick<DriveClient, "getFile">,
    lookups = MAX_FOLDER_LOOKUPS_PER_RUN,
  ) {
    this.lookupsLeft = lookups;
    this.folders = new Set(sources.flatMap((s) => (s.kind === "folder" ? [s.id] : [])));
    this.drives = new Set(sources.flatMap((s) => (s.kind === "drive" ? [s.id] : [])));
  }

  /** Whether this id is a shared drive the row selected. */
  selectsDrive(id: string | undefined): boolean {
    return id !== undefined && this.drives.has(id);
  }

  async matches(file: DriveFile): Promise<Match> {
    if (file.trashed) return "no";
    for (const source of this.sources) {
      if (source.kind === "shared" && file.sharedWithMeTime && !file.ownedByMe) return "yes";
      if (source.kind === "drive" && file.driveId === source.id) return "yes";
    }
    return this.inSelectedFolder(file);
  }

  /** Whether a folder is a selected folder or sits under one, so what a change to it shows is worth listing again. */
  async coversFolder(folder: DriveFile): Promise<Match> {
    if (folder.trashed) return "no";
    return this.folders.has(folder.id) ? "yes" : this.inSelectedFolder(folder);
  }

  private async inSelectedFolder(file: DriveFile): Promise<Match> {
    if (this.folders.size === 0) return "no";
    try {
      return (await this.under(file.parents, 0)) ? "yes" : "no";
    } catch (error) {
      if (error instanceof LookupsSpent) return "unknown";
      throw error;
    }
  }

  private async under(parents: readonly string[], depth: number): Promise<boolean> {
    if (parents.some((p) => this.folders.has(p))) return true;
    if (depth >= MAX_FOLDER_DEPTH) return false;
    for (const parent of parents) if (await this.under(await this.parentsOf(parent), depth + 1)) return true;
    return false;
  }

  private parentsOf(folderId: string): Promise<string[]> {
    let known = this.parents.get(folderId);
    if (!known) {
      if (this.lookupsLeft === 0) throw new LookupsSpent();
      this.lookupsLeft--;
      known = this.drive.getFile(folderId, "id,parents").then(
        (folder) => folder?.parents ?? [],
        (error: unknown) => {
          if (error instanceof DriveError && error.status === 403) return [];
          throw error;
        },
      );
      this.parents.set(folderId, known);
    }
    return known;
  }
}
