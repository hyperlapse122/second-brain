import { describe, expect, it } from "vitest";
import { expandCalendar } from "./ical-expand.ts";

const ics = (body: string) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//t//EN\r\nX-WR-CALNAME:Work\r\n${body}\r\nEND:VCALENDAR\r\n`;
const day = (d: string) => Date.parse(`${d}T00:00:00Z`);

const WEEKLY = ics(`BEGIN:VEVENT
UID:standup
DTSTART:20260105T090000Z
DTEND:20260105T093000Z
RRULE:FREQ=WEEKLY;BYDAY=MO
SUMMARY:Standup
END:VEVENT
BEGIN:VEVENT
UID:standup
RECURRENCE-ID:20260112T090000Z
DTSTART:20260112T100000Z
DTEND:20260112T103000Z
SUMMARY:Standup (moved)
END:VEVENT
BEGIN:VEVENT
UID:once
DTSTART:20260107T150000Z
SUMMARY:Dentist
LOCATION:Clinic
STATUS:CANCELLED
END:VEVENT`.replace(/\n/g, "\r\n"));

describe("expandCalendar", () => {
  const result = expandCalendar(WEEKLY, day("2026-01-01"), day("2026-01-27"));

  it("reads the calendar name", () => expect(result.name).toBe("Work"));

  it("expands a weekly series inside the window, honoring an overridden instance", () => {
    const standups = result.occurrences.filter((o) => o.externalId.startsWith("standup"));
    expect(standups.map((o) => new Date(o.startMs).toISOString())).toEqual([
      "2026-01-05T09:00:00.000Z",
      "2026-01-12T10:00:00.000Z",
      "2026-01-19T09:00:00.000Z",
      "2026-01-26T09:00:00.000Z",
    ]);
    expect(standups[1]?.title).toBe("Standup (moved)");
  });

  it("flags cancelled events and keeps ids stable between expansions", () => {
    const dentist = result.occurrences.find((o) => o.externalId.startsWith("once"));
    expect(dentist?.cancelled).toBe(true);
    const again = expandCalendar(WEEKLY, day("2026-01-01"), day("2026-01-27"));
    expect(again.occurrences.map((o) => o.version)).toEqual(result.occurrences.map((o) => o.version));
  });

  it("excludes occurrences outside the window", () => {
    expect(expandCalendar(WEEKLY, day("2026-01-13"), day("2026-01-20")).occurrences.map((o) => o.externalId)).toHaveLength(1);
  });

  it("converts TZID times using the VTIMEZONE", () => {
    const tz = ics(`BEGIN:VTIMEZONE
TZID:Asia/Seoul
BEGIN:STANDARD
DTSTART:19700101T000000
TZOFFSETFROM:+0900
TZOFFSETTO:+0900
TZNAME:KST
END:STANDARD
END:VTIMEZONE
BEGIN:VEVENT
UID:k
DTSTART;TZID=Asia/Seoul:20260110T090000
SUMMARY:Seoul
END:VEVENT`.replace(/\n/g, "\r\n"));
    const [o] = expandCalendar(tz, day("2026-01-01"), day("2026-02-01")).occurrences;
    expect(new Date(o!.startMs).toISOString()).toBe("2026-01-10T00:00:00.000Z");
  });
});

describe("expandCalendar for long-running series", () => {
  const series = (rule: string, start = "20000103T090000Z") =>
    ics(`BEGIN:VEVENT
UID:old
DTSTART:${start}
DTEND:${start.replace("T09", "T10")}
RRULE:${rule}
EXDATE:20261216T090000Z
SUMMARY:Old series
END:VEVENT`.replace(/\n/g, "\r\n"));
  const starts = (rule: string, from: string, to: string, start?: string) =>
    expandCalendar(series(rule, start), day(from), day(to)).occurrences.map((o) => new Date(o.startMs).toISOString());

  it("reaches today for a daily series older than the iteration cap", () => {
    expect(starts("FREQ=DAILY", "2026-12-14", "2026-12-18")).toEqual([
      "2026-12-14T09:00:00.000Z",
      "2026-12-15T09:00:00.000Z",
      "2026-12-17T09:00:00.000Z",
    ]);
  });

  it("keeps the phase of an interval and the weekdays of a weekly rule", () => {
    expect(starts("FREQ=DAILY;INTERVAL=3", "2026-12-13", "2026-12-20")).toEqual(["2026-12-15T09:00:00.000Z", "2026-12-18T09:00:00.000Z"]);
    expect(starts("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH", "2026-12-07", "2026-12-29")).toEqual([
      "2026-12-14T09:00:00.000Z",
      "2026-12-17T09:00:00.000Z",
      "2026-12-28T09:00:00.000Z",
    ]);
  });

  it("matches a full iteration when the series is short enough to walk", () => {
    const rule = "FREQ=WEEKLY;BYDAY=MO,WE,FR";
    const walked = starts(rule, "2026-12-01", "2026-12-31", "20260105T090000Z");
    expect(starts(rule, "2026-12-01", "2026-12-31", "20200106T090000Z")).toEqual(walked);
    expect(walked).toHaveLength(12);
  });

  it("returns nothing after UNTIL", () => {
    expect(starts("FREQ=DAILY;UNTIL=20100101T000000Z", "2026-12-14", "2026-12-18")).toEqual([]);
  });
});
