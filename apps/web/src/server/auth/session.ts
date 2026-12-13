import { getAuth } from "./auth.ts";

export async function getOwnerSession(headers: Headers) {
  return getAuth().api.getSession({ headers });
}
