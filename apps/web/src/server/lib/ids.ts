const ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

export function newId(prefix: string, at: number = Date.now()): string {
  let time = "";
  let t = at;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let rand = "";
  for (const b of bytes) rand += ALPHABET[b % 32];
  return `${prefix}_${time}${rand}`;
}

/** The same id for the same seed, so a retried write finds what the first one made. It carries no time, unlike `newId`. */
export async function seededId(prefix: string, seed: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed)));
  let id = "";
  for (const b of digest.subarray(0, 22)) id += ALPHABET[b % 32];
  return `${prefix}_${id}`;
}
