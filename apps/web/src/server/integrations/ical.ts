import { z } from "zod";
import { expandCalendar } from "./ical-expand.ts";
import { itemsAndRemovals, QUERIES } from "./query-cost.ts";
import { MAX_ITEMS_PER_RUN, timeoutSignal, type Provider } from "./types.ts";

export const DAY = 86_400_000;
/** The window a calendar mirrors around now. The Outlook calendar part reads the same one. */
export const LOOKBACK_DAYS = 2;
export const LOOKAHEAD_DAYS = 30;
const MAX_FEED_BYTES = 5_000_000;

async function fetchFeed(url: string): Promise<string> {
  const target = url.trim().replace(/^webcal/i, "https");
  if (!/^https:\/\//i.test(target)) throw new Error("The calendar URL must start with https:// or webcal://");
  const response = await fetch(target, { signal: timeoutSignal(), headers: { Accept: "text/calendar" } });
  if (!response.ok) throw new Error(`Calendar server answered ${response.status}`);
  const body = await response.text();
  if (body.length > MAX_FEED_BYTES) throw new Error("Calendar feed is too large");
  if (!body.includes("BEGIN:VCALENDAR")) throw new Error("That URL did not return an iCalendar feed");
  return body;
}

export const provider: Provider = {
  // `Mirror.all`, then up to 10 removals and 10 items.
  maxQueries: QUERIES.read + itemsAndRemovals(MAX_ITEMS_PER_RUN),

  parseConfig: (raw) => z.object({}).passthrough().parse(raw ?? {}),

  async validate(url) {
    const { name } = expandCalendar(await fetchFeed(url), 0, 1);
    return { label: name || new URL(url.replace(/^webcal/i, "https")).hostname };
  },

  async sync({ secret, mirror, now }) {
    const from = now - LOOKBACK_DAYS * DAY;
    const { occurrences } = expandCalendar(await fetchFeed(secret), from, now + LOOKAHEAD_DAYS * DAY);
    const live = occurrences.filter((o) => !o.cancelled);
    const liveIds = new Set(live.map((o) => o.externalId));
    const known = await mirror.all();
    let created = 0;
    let updated = 0;
    let removed = 0;
    let written = 0;

    for (const [externalId] of known) {
      if (removed >= MAX_ITEMS_PER_RUN) break;
      const start = Number(externalId.split("|").pop());
      if (!liveIds.has(externalId) && start >= now) if (await mirror.remove(externalId)) removed++;
    }
    for (const o of live) {
      if (written >= MAX_ITEMS_PER_RUN) break;
      if (known.get(o.externalId)?.version === o.version) continue;
      const result = await mirror.upsert(
        { externalId: o.externalId, version: o.version, title: o.title, content: o.content, kind: "meeting", dueAt: o.startMs, tags: ["calendar"], externalUrl: null },
        now,
      );
      // A tombstone costs queries too, so it counts toward the cap like a write.
      written++;
      if (result === "created") created++;
      else if (result === "updated") updated++;
    }
    return { cursor: { syncedAt: now }, created, updated, removed };
  },
};
