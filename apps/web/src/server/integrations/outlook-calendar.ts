import { z } from "zod";
import { GraphClient } from "./graph-client.ts";
import { m365ConfigSchema, M365Tokens, parseM365Secret } from "./m365-auth.ts";
import { hasOutlookIcalFeed } from "./outlook-ical-feed.ts";
import { MAX_ITEMS_PER_RUN, type SyncContext, type SyncOutcome } from "./types.ts";

const DAY = 86_400_000;
const LOOKBACK_DAYS = 2;
const LOOKAHEAD_DAYS = 30;
const PAGE_SIZE = 100;
const MAX_PAGES = 10;

const SELECT = "id,subject,start,end,isAllDay,isCancelled,changeKey,webLink,location,organizer,onlineMeeting,bodyPreview";

const graphTime = z.object({ dateTime: z.string(), timeZone: z.string().optional() });

const graphEventSchema = z.object({
  id: z.string().min(1),
  subject: z.string().nullish(),
  start: graphTime,
  end: graphTime.nullish(),
  isAllDay: z.boolean().default(false),
  isCancelled: z.boolean().default(false),
  changeKey: z.string().nullish(),
  webLink: z.string().nullish(),
  location: z.object({ displayName: z.string().nullish() }).nullish(),
  organizer: z.object({ emailAddress: z.object({ name: z.string().nullish(), address: z.string().nullish() }).nullish() }).nullish(),
  onlineMeeting: z.object({ joinUrl: z.string().nullish() }).nullish(),
  bodyPreview: z.string().nullish(),
});

const pageSchema = z.object({ value: z.array(graphEventSchema), "@odata.nextLink": z.string().optional() });

type GraphEvent = z.infer<typeof graphEventSchema>;

/** Graph answers in UTC (see the Prefer header) but omits the offset. */
const toMs = (time: { dateTime: string }): number => Date.parse(/[zZ]|[+-]\d\d:\d\d$/.test(time.dateTime) ? time.dateTime : `${time.dateTime}Z`);

interface Occurrence {
  externalId: string;
  version: string;
  title: string;
  content: string;
  startMs: number;
  url: string | null;
}

function occurrenceOf(event: GraphEvent): Occurrence {
  const startMs = toMs(event.start);
  const endMs = event.end ? toMs(event.end) : null;
  const title = event.subject?.trim() || "(untitled event)";
  const location = event.location?.displayName?.trim();
  const organizer = event.organizer?.emailAddress;
  const organizerLabel = organizer?.name?.trim() || organizer?.address?.trim();
  const join = event.onlineMeeting?.joinUrl?.trim();
  const preview = event.bodyPreview?.trim();
  const when = event.isAllDay ? "All day" : `${new Date(startMs).toISOString()}${endMs ? ` to ${new Date(endMs).toISOString()}` : ""}`;
  const content = [`When: ${when}`, location && `Where: ${location}`, organizerLabel && `Organizer: ${organizerLabel}`, join && `Join: ${join}`, preview && `\n${preview}`].filter(Boolean).join("\n");
  return {
    externalId: `outlook:${event.id}|${startMs}`,
    version: event.changeKey ?? `${startMs}|${endMs}|${title}|${location}|${preview}`,
    title,
    content,
    startMs,
    url: event.webLink ?? null,
  };
}

async function readWindow(client: GraphClient, from: number, to: number): Promise<{ events: GraphEvent[]; complete: boolean }> {
  const query = new URLSearchParams({ startDateTime: new Date(from).toISOString(), endDateTime: new Date(to).toISOString(), $select: SELECT, $orderby: "start/dateTime", $top: String(PAGE_SIZE) });
  let url: string | undefined = `https://graph.microsoft.com/v1.0/me/calendarView?${query}`;
  const events: GraphEvent[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const body = await client.json<unknown>(url);
    if (!body) return { events, complete: false };
    const parsed = pageSchema.parse(body);
    events.push(...parsed.value);
    url = parsed["@odata.nextLink"];
  }
  return { events, complete: !url };
}

/**
 * The calendar half of a Microsoft 365 row's sync: events in a window around now, one note per occurrence. A
 * cancelled event counts as gone. A workspace that already mirrors an Outlook calendar through an iCal row is skipped
 * until that row is removed, so no event lands in two notes.
 */
export async function syncCalendar(ctx: SyncContext, deps: { hasOutlookIcal: (workspaceId: string) => Promise<boolean> } = { hasOutlookIcal: hasOutlookIcalFeed }): Promise<SyncOutcome> {
  const { integration, config: rawConfig, secret, mirror, now, patchSecret } = ctx;
  if (await deps.hasOutlookIcal(integration.workspaceId)) {
    if (ctx.cursor.skipped !== "ical") console.error("outlook calendar sync skipped: this workspace already mirrors an Outlook calendar through an iCal feed; remove that iCal integration to use the Microsoft 365 calendar");
    return { cursor: { syncedAt: now, skipped: "ical" }, created: 0, updated: 0, removed: 0 };
  }

  const config = m365ConfigSchema.parse(rawConfig);
  const client = new GraphClient(new M365Tokens({ config, secret: parseM365Secret(secret), patch: patchSecret, now: () => Date.now() }), { Prefer: 'outlook.timezone="UTC"' });
  const { events, complete } = await readWindow(client, now - LOOKBACK_DAYS * DAY, now + LOOKAHEAD_DAYS * DAY);
  const live = events.filter((e) => !e.isCancelled).map(occurrenceOf);
  const liveIds = new Set(live.map((o) => o.externalId));
  const known = await mirror.all();
  let created = 0;
  let updated = 0;
  let removed = 0;

  // A window cut short by the page cap would make every unread event look gone.
  if (complete) {
    for (const [externalId] of known) {
      if (removed >= MAX_ITEMS_PER_RUN) break;
      const start = Number(externalId.split("|").pop());
      if (!liveIds.has(externalId) && start >= now) if (await mirror.remove(externalId)) removed++;
    }
  }
  for (const o of live) {
    if (created + updated >= MAX_ITEMS_PER_RUN) break;
    if (known.get(o.externalId)?.version === o.version) continue;
    const result = await mirror.upsert({ externalId: o.externalId, version: o.version, title: o.title, content: o.content, kind: "meeting", dueAt: o.startMs, tags: ["calendar"], externalUrl: o.url }, now);
    if (result === "created") created++;
    else if (result === "updated") updated++;
  }
  return { cursor: { syncedAt: now }, created, updated, removed };
}
