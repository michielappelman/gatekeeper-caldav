/**
 * The grantable resources (a connected account's whole set of calendars, one calendar, or a
 * subscribed calendar link), the parser for their canonical URLs, and the subresource IDs their
 * reads report.
 *
 * CalDAV servers live on arbitrary hosts, and the binding already belongs to one connected account,
 * so resource URLs use a fixed synthetic host (like gatekeeper-homeassistant's
 * `homeassistant.local`) rather than the server's. A `urlPattern` is permanent identity: never
 * change one after deploy.
 */

import type { SupportedResource } from "@gadgets/workshop-shared/gatekeeper";
import { formatSubresourceId, parseSubresourceId } from "@gadgets/gatekeeper-kit/subresource-ids";
import { CalDavError } from "./errors";

const RESOURCE_ORIGIN = "https://caldav.local";

// Inline calendar glyph, so the gatekeeper needs no hosted asset.
const CALENDAR_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\
<rect x="3" y="4.5" width="18" height="16" rx="2.5" fill="#fff" stroke="#e5484d" stroke-width="1.5"/>\
<path d="M3 9h18" stroke="#e5484d" stroke-width="1.5"/>\
<path d="M8 3v3M16 3v3" stroke="#e5484d" stroke-width="1.5" stroke-linecap="round"/>\
<circle cx="8" cy="13" r="1" fill="#e5484d"/><circle cx="12" cy="13" r="1" fill="#e5484d"/>\
<circle cx="16" cy="13" r="1" fill="#e5484d"/><circle cx="8" cy="17" r="1" fill="#e5484d"/>\
<circle cx="12" cy="17" r="1" fill="#e5484d"/>\
</svg>`;
export const CALDAV_LOGO_URL = `data:image/svg+xml;utf8,${encodeURIComponent(CALENDAR_ICON_SVG)}`;

// The account's connect card: its picker offers every calendar at once or one of them, so the
// one-calendar type below is grouped onto it instead of having a card of its own.
export const CALDAV_ACCOUNT_RESOURCE: SupportedResource = {
  urlPattern: `${RESOURCE_ORIGIN}/account`,
  title: "Calendars",
  description:
    "Read events and busy time across every calendar of the connected account and manage events " +
    "on any of them, or read and manage events on one calendar you choose.",
  icon: { url: CALDAV_LOGO_URL },
};

export const CALDAV_CALENDAR_RESOURCE: SupportedResource = {
  urlPattern: `${RESOURCE_ORIGIN}/calendar/:calendarId`,
  title: "Calendar",
  description: "Read and manage events on one calendar you choose.",
  icon: { url: CALDAV_LOGO_URL },
  groupedWith: CALDAV_ACCOUNT_RESOURCE.urlPattern,
};

export const CALDAV_SUBSCRIPTION_RESOURCE: SupportedResource = {
  urlPattern: `${RESOURCE_ORIGIN}/subscription`,
  title: "Subscribed calendar",
  description: "Read events from one published calendar link (an .ics or webcal feed). Read-only.",
  icon: { url: CALDAV_LOGO_URL },
};

export const SUPPORTED_RESOURCES: SupportedResource[] = [
  CALDAV_CALENDAR_RESOURCE, CALDAV_ACCOUNT_RESOURCE, CALDAV_SUBSCRIPTION_RESOURCE,
];

export type ResourceTarget =
  | { kind: "account" }
  | { kind: "calendar"; calendarId: string }
  | { kind: "subscription" };

export function toAccountResourceUrl(): string {
  return `${RESOURCE_ORIGIN}/account`;
}

export function toCalendarResourceUrl(calendarId: string): string {
  return `${RESOURCE_ORIGIN}/calendar/${encodeURIComponent(calendarId)}`;
}

export function toSubscriptionResourceUrl(): string {
  return `${RESOURCE_ORIGIN}/subscription`;
}

export function toResourceUrl(target: ResourceTarget): string {
  if (target.kind === "account") return toAccountResourceUrl();
  if (target.kind === "subscription") return toSubscriptionResourceUrl();
  return toCalendarResourceUrl(target.calendarId);
}

/** Parses a bound resource URL. Throws `INVALID_RESOURCE` on anything else. */
export function parseResourceUrl(url: string): ResourceTarget {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new CalDavError("INVALID_RESOURCE", "Not a valid resource URL.");
  }
  if (parsed.origin !== RESOURCE_ORIGIN || parsed.search || parsed.hash) {
    throw new CalDavError("INVALID_RESOURCE", `CalDAV resource URLs must start with ${RESOURCE_ORIGIN}/.`);
  }
  if (parsed.pathname === "/account") return { kind: "account" };
  if (parsed.pathname === "/subscription") return { kind: "subscription" };
  const match = /^\/calendar\/([^/]+)$/.exec(parsed.pathname);
  if (match) {
    let calendarId: string;
    try {
      calendarId = decodeURIComponent(match[1]);
    } catch {
      throw new CalDavError("INVALID_RESOURCE", "Malformed calendar id in resource URL.");
    }
    if (calendarId && !calendarId.includes("/")) return { kind: "calendar", calendarId };
  }
  throw new CalDavError("INVALID_RESOURCE", `Unsupported CalDAV resource URL: ${parsed.pathname}`);
}

// ---------------------------------------------------------------------------
// Subresource IDs: what a read reports, so the Workshop can ask which collaborators may see it.
// Each names a real resource; `verifyObserverAccess()` decides what access it takes.

/**
 * A CalDAV account: the server the user chose, then the calendar home that server resolved their
 * credentials to. Every read of an account or one-calendar binding reports it. Calendars are
 * personal and CalDAV gives no way to ask whether another account can see one, so a collaborator
 * may see such a read only when their own connection is to this same account.
 *
 * Users choose their server, so the server is part of the identity: a home URL alone could be
 * claimed by any server a collaborator points their own connection at. The home is the identity a
 * reconnect must already preserve, and unlike the typed username it is the server's own answer.
 */
export function accountSubresource(account: { serverUrl: string; homeUrl: string }): string {
  return formatSubresourceId({ fragments: [
    { name: "server", id: new URL(account.serverUrl).origin },
    { name: "calendar-home", id: account.homeUrl },
  ] });
}

/**
 * One connection stored by this gatekeeper, named by the id of the object holding it. A
 * subscription reports it on every read: the calendar link is a secret anyone could read with, so
 * neither it nor a digest of it (which would confirm a guessed link) may appear in an ID, and
 * there is no provider account behind it to compare. Only the connection itself can be named, and
 * only an observer holding that same connection passes, which in practice is nobody but its owner.
 */
export function connectionSubresource(userObjectId: string): string {
  return formatSubresourceId({ fragments: [{ name: "connection", id: userObjectId }] });
}

export type ReportedSubresource =
  | { kind: "account" }
  | { kind: "connection"; userObjectId: string };

function isUrl(value: string): boolean {
  return URL.canParse(value);
}

function isHttpsOrigin(value: string): boolean {
  return isUrl(value) && new URL(value).origin === value && value.startsWith("https://");
}

/** What a subresource ID names, or `undefined` for one this gatekeeper never reports. */
export function parseSubresource(id: string): ReportedSubresource | undefined {
  let fragments;
  try {
    const parsed = parseSubresourceId(id);
    if (parsed.namespace !== undefined) return undefined;
    fragments = parsed.fragments;
  } catch {
    return undefined;
  }
  if (fragments.length === 1 && fragments[0].name === "connection" && /^[0-9a-f]{64}$/.test(fragments[0].id)) {
    return { kind: "connection", userObjectId: fragments[0].id };
  }
  if (fragments.length === 2 && fragments[0].name === "server" && fragments[1].name === "calendar-home" &&
      isHttpsOrigin(fragments[0].id) && isUrl(fragments[1].id)) {
    return { kind: "account" };
  }
  return undefined;
}

/**
 * Whether a binding reports `id`. An account or one-calendar binding reports CalDAV accounts (its
 * own, including the one it named before a reconnect through another server address). Every
 * binding may report its own connection: a subscription always does, and a binding minted before
 * reads reported subresources exports it as history once its account is gone.
 */
export function isReportedBy(binding: { userObjectId: string; target: ResourceTarget }, id: string): boolean {
  const reported = parseSubresource(id);
  if (!reported) return false;
  if (reported.kind === "connection") return reported.userObjectId === binding.userObjectId;
  return binding.target.kind !== "subscription";
}
