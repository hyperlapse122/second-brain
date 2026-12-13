import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

export const getSession = createServerFn({ method: "GET" }).handler(async () => {
  const { getOwnerSession } = await import("../auth/session.ts");
  return { signedIn: (await getOwnerSession(getRequest().headers)) !== null };
});

export const logout = createServerFn({ method: "POST" }).handler(async () => {
  const { getAuth } = await import("../auth/auth.ts");
  // The TanStack Start cookie plugin copies the cleared session cookies onto this response.
  await getAuth().api.signOut({ headers: getRequest().headers });
  return { ok: true as const };
});
