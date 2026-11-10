import { describe, expect, it, vi } from "vitest";
import type { FetchLike } from "../src/caldav-api";
import {
  admitObserver,
  CalDavAccountSessionImpl,
  CalDavSessionImpl,
  historicalSubresources,
  observerIdentities,
  verifyObservers,
  type CalDavGatekeeperImplProps,
} from "../src/caldav";
import { CalDavError } from "../src/errors";
import { accountSubresource, connectionSubresource, type ResourceTarget } from "../src/resource";
import { CalendarStore, SubscriptionStore, SUBSCRIPTION_CALENDAR_ID, type CacheKv, type Grant } from "../src/store";

const OWNER = "a".repeat(64);
const SAME_ACCOUNT = "b".repeat(64);
const OTHER_ACCOUNT = "c".repeat(64);
const SUBSCRIBER = "d".repeat(64);
const DISCONNECTED = "e".repeat(64);

const HOME = "https://caldav.example.com/cal/";
const GRANT: Grant = {
  kind: "caldav", serverUrl: "https://caldav.example.com/", username: "me", password: "pw",
  homeUrl: HOME, addresses: [],
};
const FEED_URL = "https://example.com/private/s3cr3t-token/family.ics";
const FEED_GRANT: Grant = { kind: "ics", url: FEED_URL, name: "Family" };
const ACCOUNT_ID = accountSubresource(GRANT);
const WINDOW = { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-10-01T00:00:00Z") };

const EVENT = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//t//EN", "X-WR-CALNAME:Family", "BEGIN:VEVENT", "UID:e1",
  "SUMMARY:Lunch", "DTSTART:20260915T110000Z", "DTEND:20260915T120000Z", "END:VEVENT", "END:VCALENDAR", "",
].join("\r\n");

function makeKv(): CacheKv {
  const store = new Map<string, unknown>();
  return {
    get: <T>(key: string) => structuredClone(store.get(key)) as T | undefined,
    put: <T>(key: string, value: T) => void store.set(key, structuredClone(value)),
    delete: (key: string) => store.delete(key),
  };
}

/** A CalDAV server holding one calendar with one event. */
const caldavFetch: FetchLike = async (_url, init) => {
  const open = `<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">`;
  if (init?.method === "PROPFIND") {
    return new Response(`${open}<d:response><d:href>/cal/home/</d:href><d:propstat><d:prop><d:resourcetype>` +
      `<c:calendar/></d:resourcetype><d:displayname>Home</d:displayname></d:prop>` +
      `<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`, { status: 207 });
  }
  return new Response(`${open}<d:response><d:href>/cal/home/e1.ics</d:href><d:propstat><d:prop>` +
    `<d:getetag>"1"</d:getetag><c:calendar-data><![CDATA[${EVENT}]]></c:calendar-data></d:prop>` +
    `<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>`, { status: 207 });
};

type Observation = { title: string; subresources?: string[] };

/** An approval queue that records what each read reported. */
function fakeQueue() {
  const observations: Observation[] = [];
  const actions: unknown[] = [];
  const queue = {
    authorizeObservation: async (description: Observation) => void observations.push(description),
    submitAction: async (_id: number, description: unknown) => void actions.push(description),
    dup: () => queue,
    [Symbol.dispose]() {},
  };
  return { queue: queue as never, observations, actions };
}

function caldavStore() {
  return new CalendarStore(
    { getGrant: async () => GRANT, noteCredentialsExpired: async () => {} }, makeKv(), () => {}, caldavFetch);
}

describe("reads report what they disclosed", () => {
  it("a calendar reports its account on every read", async () => {
    const { queue, observations, actions } = fakeQueue();
    const subresources = vi.fn(async () => [ACCOUNT_ID]);
    const session = new CalDavSessionImpl(queue, caldavStore(), "home", subresources);

    expect((await session.getCalendar()).name).toBe("Home");
    expect(await session.listEvents(WINDOW)).toHaveLength(1);
    // An empty window is still an answer about the account.
    expect(await session.listEvents({ start: new Date("2027-01-01T00:00:00Z"), end: new Date("2027-01-02T00:00:00Z") }))
      .toEqual([]);
    await session.getCurrentTime();
    expect(observations.map(observation => observation.title)).toEqual([
      "Read calendar details", "List calendar events", "List calendar events", "Read calendar time zone",
    ]);
    for (const observation of observations) expect(observation.subresources).toEqual([ACCOUNT_ID]);
    expect(subresources).toHaveBeenCalledTimes(4);

    // A write reads only to prepare its action, and is no observation.
    await session.deleteEvent("e1.ics");
    expect(actions).toHaveLength(1);
    expect(observations).toHaveLength(4);
    // The pending delete is simulated, and the simulated read reports the same account.
    expect(await session.listEvents(WINDOW)).toEqual([]);
    expect(observations[4].subresources).toEqual([ACCOUNT_ID]);
  });

  it("the whole account reports it on every read, and so do the calendars it hands out", async () => {
    const { queue, observations } = fakeQueue();
    const session = new CalDavAccountSessionImpl(queue, caldavStore(), async () => [ACCOUNT_ID]);

    expect(await session.listCalendars()).toHaveLength(1);
    expect(await session.listEvents(WINDOW)).toHaveLength(1);
    expect(await session.getBusyTime(WINDOW)).toHaveLength(1);
    await session.getCurrentTime();
    const calendar = await session.getCalendar("home");
    // Handing out the calendar discloses nothing; its own reads do.
    expect(observations).toHaveLength(4);
    await calendar.getCalendar();
    await calendar.listEvents(WINDOW);
    expect(observations.map(observation => observation.title)).toEqual([
      "List calendars", "List calendar events", "Read busy time", "Read calendar time zone",
      "Read calendar details", "List calendar events",
    ]);
    for (const observation of observations) expect(observation.subresources).toEqual([ACCOUNT_ID]);
  });

  it("a subscription reports its connection, and nothing that reveals the link", async () => {
    const { queue, observations } = fakeQueue();
    const store = new SubscriptionStore({ getGrant: async () => FEED_GRANT }, {}, async () => new Response(EVENT));
    const session = new CalDavSessionImpl(
      queue, store, SUBSCRIPTION_CALENDAR_ID, async () => [connectionSubresource(OWNER)]);

    await session.getCalendar();
    expect(await session.listEvents(WINDOW)).toHaveLength(1);
    // The second read is served from the cached feed and reports all the same.
    expect(await session.listEvents(WINDOW)).toHaveLength(1);
    await session.getCurrentTime();
    expect(observations).toHaveLength(4);
    for (const observation of observations) {
      expect(observation.subresources).toEqual([`connection/${OWNER}`]);
      expect(JSON.stringify(observation)).not.toContain("s3cr3t");
    }
  });

  it("does not return data when the account cannot be named", async () => {
    const { queue, observations } = fakeQueue();
    const session = new CalDavSessionImpl(queue, caldavStore(), "home", async () => {
      throw new CalDavError("AUTH_REQUIRED", "The calendar account is not connected.");
    });
    await expect(session.listEvents(WINDOW)).rejects.toThrow(/not connected/);
    expect(observations).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Gatekeeper and verifier logic, over fake accounts in place of the UserAccount objects. The
// Durable Object and entrypoint classes cannot be constructed here; they only delegate to these.

const GRANTS: Record<string, Grant | undefined> = {
  [OWNER]: GRANT,
  // Another connection to the same account, with its own password.
  [SAME_ACCOUNT]: { ...GRANT, password: "another app-specific password" },
  [OTHER_ACCOUNT]: { ...GRANT, username: "you", homeUrl: "https://caldav.example.com/other/" },
  [SUBSCRIBER]: FEED_GRANT,
  [DISCONNECTED]: undefined,
};

const account = (id: string) => ({
  async getReadIdentity() {
    const grant = GRANTS[id];
    if (!grant) return { connected: false };
    return grant.kind === "caldav" ? { connected: true, account: accountSubresource(grant) } : { connected: true };
  },
});

/** A verifier as `verifyObserverAccess()` calls it: only its vendor-specific method. */
function verifier(userObjectId?: string) {
  return {
    async identities() {
      if (!userObjectId) throw new Error("This calendar connection's verifier does not name its account.");
      return observerIdentities(userObjectId, account(userObjectId));
    },
  } as never;
}

/** One binding's observer methods, as CalDavGatekeeperImpl delegates them. */
function gatekeeper(userObjectId: string, target: ResourceTarget, reportsSubresources?: true) {
  const props: CalDavGatekeeperImplProps = { userObjectId, target, ...(reportsSubresources ? { reportsSubresources } : {}) };
  return {
    verifyObserverAccess: (observers: { id: string; verifier: never }[], subresources: string[]) =>
      verifyObservers(props, observers, subresources),
    getHistoricalSubresources: () => historicalSubresources(props, account(userObjectId)),
    addObserver: async (_id: string, _verifier: never) => admitObserver(props),
  };
}

const observers = (...ids: string[]) => ids.map(id => ({ id, verifier: verifier(id) }));
const CALENDAR: ResourceTarget = { kind: "calendar", calendarId: "home" };

describe("verifyObserverAccess", () => {
  it("names each observer's own connection and account", async () => {
    expect(await observerIdentities(OWNER, account(OWNER))).toEqual([connectionSubresource(OWNER), ACCOUNT_ID]);
    expect(await observerIdentities(SUBSCRIBER, account(SUBSCRIBER))).toEqual([connectionSubresource(SUBSCRIBER)]);
    await expect(observerIdentities(DISCONNECTED, account(DISCONNECTED))).rejects.toThrow(/not connected/);
  });

  it("allows a collaborator connected to the same account and denies any other", async () => {
    for (const target of [CALENDAR, { kind: "account" }] as ResourceTarget[]) {
      expect(await gatekeeper(OWNER, target, true).verifyObserverAccess(
        observers(SAME_ACCOUNT, OTHER_ACCOUNT, SUBSCRIBER), [ACCOUNT_ID]))
        .toEqual({ allowedObserverIds: [SAME_ACCOUNT] });
    }
  });

  it("tells accounts on different servers apart, even with the same calendar home", async () => {
    const elsewhere = accountSubresource({ ...GRANT, serverUrl: "https://evil.example/" });
    expect(await verifyObservers({ userObjectId: OWNER, target: CALENDAR }, observers(SAME_ACCOUNT), [elsewhere]))
      .toEqual({ allowedObserverIds: [] });
  });

  it("admits nobody else to a subscription, not even another subscriber to the same link", async () => {
    const subscription = gatekeeper(OWNER, { kind: "subscription" }, true);
    expect(await subscription.verifyObserverAccess(
      observers(SUBSCRIBER, SAME_ACCOUNT, OTHER_ACCOUNT), [connectionSubresource(OWNER)]))
      .toEqual({ allowedObserverIds: [] });
    // Only the connection that holds the subscription is the same one.
    expect(await gatekeeper(SUBSCRIBER, { kind: "subscription" }, true).verifyObserverAccess(
      observers(SUBSCRIBER), [connectionSubresource(SUBSCRIBER)]))
      .toEqual({ allowedObserverIds: [SUBSCRIBER] });
  });

  it("refuses IDs the binding never reports", async () => {
    const calendar = gatekeeper(OWNER, CALENDAR, true);
    for (const id of ["private", "global", "account/me", connectionSubresource(OTHER_ACCOUNT)]) {
      await expect(calendar.verifyObserverAccess(observers(SAME_ACCOUNT), [ACCOUNT_ID, id]), id)
        .rejects.toThrow(/never reported/);
    }
    await expect(gatekeeper(OWNER, { kind: "subscription" }, true)
      .verifyObserverAccess(observers(SAME_ACCOUNT), [ACCOUNT_ID])).rejects.toThrow(/never reported/);
  });

  it("fails, rather than denying, when an observer's account cannot be told", async () => {
    const calendar = gatekeeper(OWNER, CALENDAR, true);
    await expect(calendar.verifyObserverAccess(observers(SAME_ACCOUNT, DISCONNECTED), [ACCOUNT_ID]))
      .rejects.toThrow(/not connected/);
    // A verifier minted before verifiers named their account.
    await expect(calendar.verifyObserverAccess([{ id: "old", verifier: verifier() }], [ACCOUNT_ID]))
      .rejects.toThrow(/does not name its account/);
  });
});

describe("bindings minted since reads report subresources", () => {
  it("admit observers without a check and have no history", async () => {
    for (const target of [CALENDAR, { kind: "account" }, { kind: "subscription" }] as ResourceTarget[]) {
      const binding = gatekeeper(OWNER, target, true);
      await expect(binding.addObserver("u1", verifier(OTHER_ACCOUNT))).resolves.toBeUndefined();
      expect(await binding.getHistoricalSubresources()).toEqual([]);
    }
  });
});

describe("bindings minted before", () => {
  it("still refuse every observer", async () => {
    for (const target of [CALENDAR, { kind: "account" }, { kind: "subscription" }] as ResourceTarget[]) {
      const binding = gatekeeper(OWNER, target);
      await expect(binding.addObserver("u1", verifier(SAME_ACCOUNT))).rejects.toThrow(/cannot be shared/);
    }
  });

  it("export the account they read as history, and verify it like any read", async () => {
    for (const target of [CALENDAR, { kind: "account" }] as ResourceTarget[]) {
      const binding = gatekeeper(OWNER, target);
      const history = await binding.getHistoricalSubresources();
      expect(history).toEqual([ACCOUNT_ID]);
      expect(await binding.getHistoricalSubresources()).toEqual(history);
      expect(await binding.verifyObserverAccess(observers(SAME_ACCOUNT, OTHER_ACCOUNT), history))
        .toEqual({ allowedObserverIds: [SAME_ACCOUNT] });
    }
  });

  it("export their connection when there is no account to name, which admits nobody", async () => {
    const subscription = gatekeeper(SUBSCRIBER, { kind: "subscription" });
    expect(await subscription.getHistoricalSubresources()).toEqual([connectionSubresource(SUBSCRIBER)]);

    const orphan = gatekeeper(DISCONNECTED, CALENDAR);
    const history = await orphan.getHistoricalSubresources();
    expect(history).toEqual([connectionSubresource(DISCONNECTED)]);
    expect(await orphan.verifyObserverAccess(observers(SAME_ACCOUNT, OTHER_ACCOUNT), history))
      .toEqual({ allowedObserverIds: [] });
  });
});
