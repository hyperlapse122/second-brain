export type OriginResult = { ok: true; origin: string } | { ok: false; reason: "empty" | "invalid" | "insecure" };

/** Hosts a development build may reach over plain http: this machine, and this machine seen from the Android emulator. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "10.0.2.2"]);

export function parseServerOrigin(input: string, { allowLocalHttp }: { allowLocalHttp: boolean }): OriginResult {
  const text = input.trim();
  if (!text) return { ok: false, reason: "empty" };
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (url.username || url.password || !url.hostname) return { ok: false, reason: "invalid" };
  if (url.protocol === "https:") return { ok: true, origin: url.origin };
  if (url.protocol !== "http:") return { ok: false, reason: "invalid" };
  return allowLocalHttp && LOCAL_HOSTS.has(url.hostname) ? { ok: true, origin: url.origin } : { ok: false, reason: "insecure" };
}
