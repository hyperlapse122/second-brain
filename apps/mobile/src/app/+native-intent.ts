import { REDIRECT_URI } from "../core/oauth";

/** The sign-in redirect belongs to the browser session that is waiting for it, not to the router. */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string | null {
  if (path.startsWith(REDIRECT_URI)) return initial ? "/" : null;
  return path;
}
