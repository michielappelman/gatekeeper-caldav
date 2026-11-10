import { describe, expect, it } from "vitest";
import { CalDavError } from "../src/errors";
import {
  accountSubresource,
  CALDAV_ACCOUNT_RESOURCE,
  CALDAV_CALENDAR_RESOURCE,
  connectionSubresource,
  isReportedBy,
  parseResourceUrl,
  parseSubresource,
  toAccountResourceUrl,
  toCalendarResourceUrl,
} from "../src/resource";

describe("resource", () => {
  it("round-trips both resource URLs and matches their patterns", () => {
    expect(parseResourceUrl(toAccountResourceUrl())).toEqual({ kind: "account" });
    const url = toCalendarResourceUrl("shared one");
    expect(url).toBe("https://caldav.local/calendar/shared%20one");
    expect(parseResourceUrl(url)).toEqual({ kind: "calendar", calendarId: "shared one" });
    expect(new URLPattern(CALDAV_ACCOUNT_RESOURCE.urlPattern).test(toAccountResourceUrl())).toBe(true);
    expect(new URLPattern(CALDAV_CALENDAR_RESOURCE.urlPattern).test(url)).toBe(true);
    expect(new URLPattern(CALDAV_CALENDAR_RESOURCE.urlPattern).test(toAccountResourceUrl())).toBe(false);
  });

  it("rejects foreign hosts, extra paths, queries, hashes, and slashes in ids", () => {
    for (const url of [
      "https://evil.example/account",
      "https://caldav.local/calendar/a/b",
      "https://caldav.local/calendar/a%2Fb",
      "https://caldav.local/account?x=1",
      "https://caldav.local/account#x",
      "https://caldav.local/calendar/",
      "not a url",
    ]) {
      expect(() => parseResourceUrl(url), url).toThrow(CalDavError);
    }
  });
});

describe("subresource IDs", () => {
  const USER = "a".repeat(64);
  const OTHER = "b".repeat(64);
  const account = accountSubresource({
    serverUrl: "https://caldav.icloud.com/", homeUrl: "https://p42-caldav.icloud.com/1234/calendars/",
  });

  it("names a CalDAV account by its server and calendar home", () => {
    expect(account).toBe("server/https%3A%2F%2Fcaldav.icloud.com/calendar-home/https%3A%2F%2Fp42-caldav.icloud.com%2F1234%2Fcalendars%2F");
    expect(parseSubresource(account)).toEqual({ kind: "account" });
    // The same home claimed through another server is another identity.
    expect(accountSubresource({ serverUrl: "https://evil.example/dav", homeUrl: "https://p42-caldav.icloud.com/1234/calendars/" }))
      .not.toBe(account);
  });

  it("names a subscription by its connection, never by its link", () => {
    expect(connectionSubresource(USER)).toBe(`connection/${USER}`);
    expect(parseSubresource(connectionSubresource(USER))).toEqual({ kind: "connection", userObjectId: USER });
  });

  it("parses nothing else", () => {
    for (const id of [
      "", "global", "private", "connection/short", `connection/${USER}/x/y`, `caldav/connection/${USER}`,
      "server/https%3A%2F%2Fcaldav.icloud.com", "server/caldav.icloud.com/calendar-home/https%3A%2F%2Fa.example%2F",
      "server/http%3A%2F%2Fa.example/calendar-home/https%3A%2F%2Fa.example%2F",
      "server/https%3A%2F%2Fa.example%2Fpath/calendar-home/https%3A%2F%2Fa.example%2F",
      "server/https%3A%2F%2Fa.example/calendar-home/nonsense",
      "server/https%3a%2f%2fa.example/calendar-home/https%3A%2F%2Fa.example%2F",
    ]) {
      expect(parseSubresource(id), id).toBeUndefined();
    }
  });

  it("knows which IDs each kind of binding reports", () => {
    const calendar = { userObjectId: USER, target: { kind: "calendar", calendarId: "home" } } as const;
    const whole = { userObjectId: USER, target: { kind: "account" } } as const;
    const subscription = { userObjectId: USER, target: { kind: "subscription" } } as const;
    expect(isReportedBy(calendar, account)).toBe(true);
    expect(isReportedBy(whole, account)).toBe(true);
    expect(isReportedBy(subscription, account)).toBe(false);
    for (const binding of [calendar, whole, subscription]) {
      expect(isReportedBy(binding, connectionSubresource(USER))).toBe(true);
      expect(isReportedBy(binding, connectionSubresource(OTHER))).toBe(false);
      expect(isReportedBy(binding, "private")).toBe(false);
    }
  });
});
