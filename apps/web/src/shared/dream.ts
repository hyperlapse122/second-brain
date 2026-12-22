/** The change one dream proposal makes. The registry in `server/domain/dreams/kinds.ts` owns what each kind does. */
export type DreamChange =
  | { kind: "merge"; keepId: string; absorbIds: string[]; title: string; content: string; tags: string[] }
  | { kind: "supersede"; newerId: string; olderId: string }
  | { kind: "retag"; from: string[]; to: string }
  | { kind: "archive"; containerId: string }
  | { kind: "move"; noteId: string; containerId: string };

export type DreamKind = DreamChange["kind"];

/** Note or container id to the version of it a proposal read, or that applying it produced. */
export type Versions = Record<string, number>;

/** How many proposals one listing returns, newest first. */
export const DREAM_LIST_LIMIT = 50;
