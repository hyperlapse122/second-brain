import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ rows: [] as { secretEnc: string | null }[] }));
vi.mock("cloudflare:workers", () => ({ env: { ENCRYPTION_KEY: "k" } }));
vi.mock("../db/client.ts", () => ({ db: () => ({ select: () => ({ from: () => ({ where: async () => store.rows }) }) }) }));
vi.mock("../lib/crypto.ts", () => ({
  decryptString: async (_key: string, enc: string) => {
    if (enc === "broken") throw new Error("bad ciphertext");
    return enc;
  },
}));

const { hasOutlookIcalFeed } = await import("./outlook-ical-feed.ts");

const feeds = (...urls: (string | null)[]) => {
  store.rows = urls.map((secretEnc) => ({ secretEnc }));
};

beforeEach(() => {
  store.rows = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("hasOutlookIcalFeed", () => {
  it.each(["https://outlook.office365.com/owa/calendar/x/reachcalendar.ics", "webcal://outlook.office.com/owa/calendar/x.ics", " HTTPS://OUTLOOK.LIVE.COM/owa/calendar/x.ics "])("recognises %s", async (url) => {
    feeds(url);
    expect(await hasOutlookIcalFeed("ws_1")).toBe(true);
  });

  it("ignores feeds from other hosts, look-alike hosts, rows without a secret, and unparsable URLs", async () => {
    feeds("https://calendar.google.com/x.ics", "https://outlook.office365.com.evil.example/x.ics", null, "not a url");
    expect(await hasOutlookIcalFeed("ws_1")).toBe(false);
  });

  it("skips a row that fails to decrypt and still finds an Outlook feed after it", async () => {
    feeds("broken", "https://outlook.office365.com/x.ics");
    expect(await hasOutlookIcalFeed("ws_1")).toBe(true);
    feeds("broken");
    expect(await hasOutlookIcalFeed("ws_1")).toBe(false);
  });
});
