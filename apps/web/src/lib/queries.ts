import { queryOptions, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { listAskThreadsFn } from "@/server/fns/ask";
import { getBriefFn } from "@/server/fns/brief";
import { listDreamProposalsFn } from "@/server/fns/dreams";
import { listMentionNotesFn, listNotesFn, getNoteFn, noteHistoryFn } from "@/server/fns/notes";
import { getContainerFn, listContainersFn, listWorkspacesFn } from "@/server/fns/organize";
import { recallFn } from "@/server/fns/recall";
import { listReviewsFn } from "@/server/fns/reviews";

export const workspacesQuery = () =>
  queryOptions({ queryKey: ["workspaces"], queryFn: () => listWorkspacesFn(), staleTime: 60_000 });

export type ContainerFilter = Parameters<typeof listContainersFn>[0]["data"];
export type ContainerOption = Awaited<ReturnType<typeof listContainersFn>>[number];
export const containersQuery = (filter: ContainerFilter = {}) =>
  queryOptions({ queryKey: ["containers", filter], queryFn: () => listContainersFn({ data: filter }) });

export const containerQuery = (id: string) =>
  queryOptions({ queryKey: ["container", id], queryFn: () => getContainerFn({ data: { id } }) });

export type NoteFilter = Parameters<typeof listNotesFn>[0]["data"];
export const notesQuery = (filter: NoteFilter = {}) =>
  queryOptions({ queryKey: ["notes", filter], queryFn: () => listNotesFn({ data: filter }) });

export const mentionNotesQuery = (query: string, workspace?: string) =>
  queryOptions({
    queryKey: ["mention-notes", workspace ?? "all", query],
    queryFn: () => listMentionNotesFn({ data: { query, workspace } }),
    staleTime: 15_000,
  });

export const noteQuery = (id: string) =>
  queryOptions({ queryKey: ["note", id], queryFn: () => getNoteFn({ data: { id } }) });

export const historyQuery = (id: string) =>
  queryOptions({ queryKey: ["history", id], queryFn: () => noteHistoryFn({ data: { id } }) });

export const briefQuery = (workspace?: string) =>
  queryOptions({ queryKey: ["brief", workspace ?? "all"], queryFn: () => getBriefFn({ data: { workspace } }) });

export const reviewsQuery = (workspace?: string) =>
  queryOptions({ queryKey: ["reviews", workspace ?? "all"], queryFn: () => listReviewsFn({ data: { workspace } }) });

export type DreamStatusFilter = NonNullable<Parameters<typeof listDreamProposalsFn>[0]["data"]["status"]>;
export const dreamsQuery = (workspace: string | undefined, status: DreamStatusFilter) =>
  queryOptions({ queryKey: ["dreams", workspace ?? "all", status], queryFn: () => listDreamProposalsFn({ data: { workspace, status } }) });

export type RecallFilter = Omit<Parameters<typeof recallFn>[0]["data"], "query" | "limit">;

export const askThreadsQuery = () => queryOptions({ queryKey: ["ask-threads"], queryFn: () => listAskThreadsFn() });

export const recallQuery = (query: string, filter: RecallFilter = {}) =>
  queryOptions({
    queryKey: ["recall", filter, query],
    queryFn: () => recallFn({ data: { ...filter, query, limit: 30 } }),
    enabled: query.trim().length > 0,
    staleTime: 15_000,
  });

export function noteKeys(noteId?: string): QueryKey[] {
  const keys: QueryKey[] = [["notes"], ["mention-notes"], ["brief"], ["workspaces"], ["containers"], ["recall"], ["reviews"], ["dreams"]];
  if (noteId) keys.push(["note", noteId], ["history", noteId]);
  return keys;
}

export function invalidateNotes(qc: QueryClient, noteId?: string) {
  return Promise.all(noteKeys(noteId).map((queryKey) => qc.invalidateQueries({ queryKey })));
}
