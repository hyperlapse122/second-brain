/** The change one dream proposal makes. The registry in `server/domain/dreams/kinds.ts` owns what each kind does. */
export type DreamChange =
  | { kind: "merge"; keepId: string; absorbIds: string[]; title: string; content: string; tags: string[] }
  | { kind: "supersede"; newerId: string; olderId: string }
  | { kind: "retag"; from: string[]; to: string };

export type DreamKind = DreamChange["kind"];

/** Note id to the version of that note a proposal read, or that applying it produced. */
export type NoteVersions = Record<string, number>;
