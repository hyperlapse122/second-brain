import type { Persister } from "@tanstack/react-query-persist-client";

/** Keeps saved notes with the server they came from: what another server's session left behind is removed, not shown. */
export function ownedPersister(inner: Persister, signedInTo: () => string | null): Persister {
  const owner = () => signedInTo() ?? "";
  return {
    persistClient: (client) => inner.persistClient({ ...client, buster: owner() }),
    async restoreClient() {
      const saved = await inner.restoreClient();
      if (!saved) return undefined;
      // The caller compares `buster` with its own, which is empty.
      if (saved.buster === owner()) return { ...saved, buster: "" };
      await inner.removeClient();
      return undefined;
    },
    removeClient: () => inner.removeClient(),
  };
}
