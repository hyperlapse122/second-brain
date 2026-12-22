import { QueryClient } from "@tanstack/react-query";
import { persistQueryClientRestore, persistQueryClientSave, type PersistedClient } from "@tanstack/react-query-persist-client";
import { describe, expect, it } from "vitest";
import { ownedPersister } from "./owned-persister";

const A = "https://a.example";

/** One device: what is on disk outlives each launch, which starts with an empty cache. */
function device() {
  let disk: PersistedClient | undefined;
  let signedInTo: string | null = A;
  const persister = ownedPersister(
    {
      persistClient: (client) => void (disk = JSON.parse(JSON.stringify(client)) as PersistedClient),
      restoreClient: () => disk,
      removeClient: () => void (disk = undefined),
    },
    () => signedInTo,
  );
  return {
    signIn: (origin: string | null) => (signedInTo = origin),
    onDisk: () => disk,
    async save() {
      const queryClient = new QueryClient();
      queryClient.setQueryData(["brief"], "notes of a");
      await persistQueryClientSave({ queryClient, persister });
      queryClient.clear();
    },
    async launch() {
      const queryClient = new QueryClient();
      await persistQueryClientRestore({ queryClient, persister });
      const brief = queryClient.getQueryData(["brief"]);
      queryClient.clear();
      return brief;
    },
  };
}

describe("ownedPersister", () => {
  it("brings the notes back for the server they came from", async () => {
    const phone = device();
    await phone.save();
    expect(await phone.launch()).toBe("notes of a");
  });

  it.each([null, "https://b.example"])("removes them when the app finds itself signed in to %s", async (origin) => {
    const phone = device();
    await phone.save();
    phone.signIn(origin);
    expect(await phone.launch()).toBeUndefined();
    expect(phone.onDisk()).toBeUndefined();
  });
});
