import { z } from "zod";

/**
 * The `/api/v1` contract between the Worker and the mobile app. An installed app outlives the server it was built
 * against, so response fields that name a server enum (`kind`, `status`, `color`) are plain strings: a value the app
 * does not know must still parse.
 */

export const MAX_CAPTURE_FILE_BYTES = 10_000_000;

const timestamp = z.iso.datetime();

export const noteRow = z.object({
  id: z.string(),
  title: z.string(),
  /** Workspace slug. */
  workspace: z.string(),
  /** Container name, or null for the Inbox. */
  container: z.string().nullable(),
  kind: z.string(),
  status: z.string(),
  tags: z.array(z.string()),
  due: timestamp.nullable(),
  done: timestamp.nullable(),
  created: timestamp,
  updated: timestamp,
  source: z.string(),
  pinned: z.boolean(),
  /**
   * The classifier's container: one that exists, or a new one that accepting creates. It can outlive a move, so offer
   * it only while `container` is null.
   */
  suggested: z.union([z.object({ id: z.string(), name: z.string() }), z.object({ new: z.literal(true), kind: z.string(), name: z.string() })]).nullable(),
  summary: z.string(),
  highlights: z.array(z.string()),
  /** Cut short in lists; whole in `noteDetail`. */
  content: z.string(),
});
export type NoteRow = z.infer<typeof noteRow>;

export const noteDetail = z.object({
  note: noteRow.extend({ url: z.string().nullable(), trashed: z.boolean() }),
  links: z.array(z.object({ direction: z.enum(["out", "in"]), type: z.string(), id: z.string(), title: z.string() })),
});
export type NoteDetail = z.infer<typeof noteDetail>;

/** `next` is opaque: pass it back as `cursor`. Null on the last page. */
export const notePage = z.object({ notes: z.array(noteRow), next: z.string().nullable() });
export type NotePage = z.infer<typeof notePage>;

export const recallResult = z.object({ hits: z.array(noteRow) });

export const briefResult = z.object({
  overdue: z.array(noteRow),
  upcoming: z.array(noteRow),
  inbox: z.object({ count: z.number(), oldest: z.array(noteRow) }),
  latestReview: noteRow.nullable(),
  capturedThisWeek: z.number(),
});
export type BriefResult = z.infer<typeof briefResult>;

export const workspaceList = z.object({
  /** Workspace id. */
  default: z.string(),
  canWrite: z.boolean(),
  workspaces: z.array(z.object({ id: z.string(), slug: z.string(), name: z.string(), kind: z.string(), color: z.string(), status: z.string() })),
});
export type WorkspaceList = z.infer<typeof workspaceList>;

export const containerList = z.object({
  containers: z.array(
    z.object({ id: z.string(), workspace: z.string(), kind: z.string(), name: z.string(), description: z.string(), status: z.string(), deadline: timestamp.nullable(), noteCount: z.number() }),
  ),
});
export type ContainerList = z.infer<typeof containerList>;

/**
 * Makes a capture safe to send again. The server derives the note's id from `key`, so a second request with the same
 * key returns the note the first one made. `at` is when the user captured it, which an offline app sends much later.
 */
export const captureOnce = z.object({
  key: z.uuid(),
  at: z.iso.datetime({ offset: true }).refine((at) => Date.parse(at) >= 0, "must not be before 1970"),
});
export type CaptureOnce = z.infer<typeof captureOnce>;

/** The `meta` part of `POST /capture/file`; `content` is the user's own words about the file. */
export const fileCaptureMeta = z.object({
  /** The file's name with its extension. React Native percent-encodes the name on the file part, so send it here. */
  name: z.string().min(1).max(255).optional(),
  content: z.string().optional(),
  title: z.string().optional(),
  workspace: z.string().optional(),
  source: z.string().max(40).optional(),
  once: captureOnce.optional(),
});
export type FileCaptureMeta = z.infer<typeof fileCaptureMeta>;

export const captureResult = z.object({ id: z.string() });

export const resolveRequest = z.object({ action: z.enum(["done", "reopen"]) });
export const moveRequest = z.object({ workspace: z.string().optional(), container: z.string().nullable() });

/**
 * `unavailable` and `internal` are worth a retry. `conflict` means someone else changed the note first: read it again
 * before retrying. The others fail the same way again.
 */
export const apiError = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
