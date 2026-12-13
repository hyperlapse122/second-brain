import ICAL from "ical.js";

export interface Occurrence {
  externalId: string;
  version: string;
  title: string;
  content: string;
  startMs: number;
  endMs: number | null;
  cancelled: boolean;
}

const MAX_ITERATIONS = 5000;
const MAX_TOTAL_ITERATIONS = 50_000;
const DAY_MS = 86_400_000;

/**
 * Where to start iterating a series so an old one reaches `from` in a few steps. A DAILY or WEEKLY rule
 * without COUNT repeats exactly every `interval` days or weeks, so its start can move forward by whole
 * periods without changing any later occurrence. The moved start lands at least a period before
 * `from`; the iterator always yields its start once, and that extra instance falls outside the window.
 * Other rules (COUNT, MONTHLY, YEARLY, HOURLY) start at DTSTART; the iteration caps bound them.
 */
function iterationStart(event: ICAL.Event, from: number): ICAL.Time {
  const start = event.startDate;
  const rules = event.component.getAllProperties("rrule");
  const rule = rules.length === 1 ? (rules[0]!.getFirstValue() as ICAL.Recur) : null;
  if (!rule || rule.count || (rule.freq !== "DAILY" && rule.freq !== "WEEKLY")) return start;
  const periodDays = (rule.interval || 1) * (rule.freq === "WEEKLY" ? 7 : 1);
  const daysBefore = Math.floor((from - start.toJSDate().getTime()) / DAY_MS) - periodDays - 1;
  const periods = Math.floor(daysBefore / periodDays);
  if (periods <= 0) return start;
  const moved = start.clone();
  moved.adjust(periods * periodDays, 0, 0, 0);
  return moved;
}

const text = (event: ICAL.Event, name: string): string => String(event.component.getFirstPropertyValue(name) ?? "").trim();

export function expandCalendar(ics: string, from: number, to: number): { name: string; occurrences: Occurrence[] } {
  const root = new ICAL.Component(ICAL.parse(ics));
  for (const zone of root.getAllSubcomponents("vtimezone")) {
    ICAL.TimezoneService.register(zone);
  }
  const masters = new Map<string, ICAL.Event>();
  const exceptions: ICAL.Event[] = [];
  const events = root.getAllSubcomponents("vevent").map((c) => new ICAL.Event(c));
  for (const event of events) {
    if (event.isRecurrenceException()) exceptions.push(event);
    else masters.set(event.uid, event);
  }
  for (const exception of exceptions) masters.get(exception.uid)?.relateException(exception);

  const out: Occurrence[] = [];
  const add = (event: ICAL.Event, start: ICAL.Time, end: ICAL.Time | null, summary: string) => {
    const startMs = start.toJSDate().getTime();
    if (startMs < from || startMs >= to) return;
    const endMs = end ? end.toJSDate().getTime() : null;
    const cancelled = text(event, "status").toUpperCase() === "CANCELLED";
    const location = text(event, "location");
    const description = text(event, "description");
    const title = summary || "(untitled event)";
    const when = start.isDate ? "All day" : `${new Date(startMs).toISOString()}${endMs ? ` to ${new Date(endMs).toISOString()}` : ""}`;
    const content = [`When: ${when}`, location && `Where: ${location}`, description && `\n${description}`].filter(Boolean).join("\n");
    out.push({
      externalId: `${event.uid}|${startMs}`,
      version: `${startMs}|${[endMs, title, location, description, cancelled, text(event, "sequence")].join("|")}`,
      title,
      content,
      startMs,
      endMs,
      cancelled,
    });
  };

  let budget = MAX_TOTAL_ITERATIONS;
  for (const event of masters.values()) {
    if (!event.isRecurring()) {
      add(event, event.startDate, event.endDate, event.summary);
      continue;
    }
    const iterator = event.iterator(iterationStart(event, from));
    for (let i = 0, next = iterator.next(); next && i < MAX_ITERATIONS && budget > 0; i++, budget--, next = iterator.next()) {
      if (next.toJSDate().getTime() >= to) break;
      const details = event.getOccurrenceDetails(next);
      add(details.item, details.startDate, details.endDate, details.item.summary);
    }
  }
  return { name: String(root.getFirstPropertyValue("x-wr-calname") ?? "").trim(), occurrences: out };
}
