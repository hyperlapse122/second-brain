import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import { keepPreviousData, QueryClient, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import Storage from "expo-sqlite/kv-store";
import { isRetryable, toApiError } from "../core/api-error";
import { ownedPersister } from "../core/owned-persister";
import { usableWorkspace } from "../core/workspace";
import { api } from "./api";
import { prefsStore } from "./prefs";
import { noteActiveWorkspaces, sessionStore } from "./session";
import { useStore } from "./store";

/** How long the last-read data stays on the device for reading offline. */
export const CACHE_AGE = 7 * 86_400_000;

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: CACHE_AGE,
      // Fetch even when the system says offline, so a screen ends in an error with a retry and not in a spinner.
      networkMode: "always",
      retry: (count, error) => count < 1 && isRetryable(toApiError(error)),
    },
    mutations: { networkMode: "always" },
  },
});

export const persister = ownedPersister(createAsyncStoragePersister({ storage: Storage, key: "query-cache" }), () => {
  const session = sessionStore.get();
  return session.status === "signedIn" ? session.origin : null;
});

export async function wipeCache(): Promise<void> {
  await queryClient.cancelQueries();
  queryClient.clear();
  await persister.removeClient();
}

/** Every screen reads notes through these keys, so one change refreshes them all. */
export const refreshNotes = () =>
  Promise.all(["brief", "notes", "note", "containers", "recall"].map((key) => queryClient.invalidateQueries({ queryKey: [key] })));

export const useWorkspaces = () =>
  useQuery({
    queryKey: ["workspaces"],
    async queryFn({ signal }) {
      const answer = await api.workspaces(signal);
      await noteActiveWorkspaces(answer.workspaces.filter((w) => w.status === "active").map((w) => w.slug)).catch(() => {});
      return answer;
    },
  });

/** False until the server has said otherwise: a read-only grant must not see controls that fail. */
export const useCanWrite = (): boolean => useWorkspaces().data?.canWrite ?? false;

/** The workspace the three tabs show, or null for all. A saved one the server no longer lists counts as all. */
export function useFilter(): string | null {
  const { filterWorkspace, activeWorkspaces } = useStore(prefsStore);
  return usableWorkspace(filterWorkspace, activeWorkspaces);
}

export const useBrief = (workspace: string | null) => useQuery({ queryKey: ["brief", workspace], queryFn: ({ signal }) => api.brief(workspace, signal) });

export const useContainers = (workspace: string | null) =>
  useQuery({ queryKey: ["containers", workspace], queryFn: ({ signal }) => api.containers(workspace, signal) });

export const useNotes = (workspace: string | null, container: string | null) =>
  useInfiniteQuery({
    queryKey: ["notes", workspace, container],
    queryFn: ({ pageParam, signal }) => api.notes({ workspace, container, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
  });

export const useNote = (id: string, enabled = true) => useQuery({ queryKey: ["note", id], queryFn: ({ signal }) => api.note(id, signal), enabled });

/** A query for words no longer typed is cancelled through its signal. */
export const useRecall = (query: string, workspace: string | null) =>
  useQuery({
    queryKey: ["recall", workspace, query],
    queryFn: ({ signal }) => api.recall(query, workspace, signal),
    enabled: query.length > 0,
    placeholderData: keepPreviousData,
  });
