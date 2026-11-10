import {
  Field, h, HierarchyPicker, Section,
  type ConfiguratorUIHierarchyItem, type ConfiguratorUISpec,
} from "@gadgets/configurator-ui";
import type {
  CalDavCalendarConfiguratorRpc,
  CalDavCalendarConfiguratorValues,
  ConfiguratorOption,
} from "./caldav-calendar-configurator-types";

// The one card for a calendar account: connect every calendar at once, or one of them.
//
// Must mirror the URL patterns and toAccountResourceUrl()/toCalendarResourceUrl() in
// ../resource.ts, which is what actually mints the capability. This module is transpiled on its
// own and cannot import those, so `__tests__/configurator.test.ts` keeps the copies honest.
const RESOURCE_ORIGIN = "https://caldav.local";
const ACCOUNT_URL = `${RESOURCE_ORIGIN}/account`;
const CALENDAR_URL_PREFIX = `${RESOURCE_ORIGIN}/calendar/`;
const ACCOUNT_PATTERN = ACCOUNT_URL;
const CALENDAR_PATTERN = `${CALENDAR_URL_PREFIX}:calendarId`;

const calendarUrl = (calendarId: string): string => `${CALENDAR_URL_PREFIX}${encodeURIComponent(calendarId)}`;

/** The resource type a chosen URL binds, or undefined when it is neither. */
const patternOf = (target: string): string | undefined =>
  target === ACCOUNT_URL ? ACCOUNT_PATTERN
  : target.startsWith(CALENDAR_URL_PREFIX) && target.length > CALENDAR_URL_PREFIX.length ? CALENDAR_PATTERN
  : undefined;

/** Whether the Workshop accepts a type. An older Workshop does not say, and takes any. */
const acceptsPattern = (accepted: readonly string[] | undefined, pattern: string): boolean =>
  accepted === undefined || accepted.includes(pattern);

const accepts = (accepted: readonly string[] | undefined, target: string): boolean => {
  const pattern = patternOf(target);
  return pattern !== undefined && acceptsPattern(accepted, pattern);
};

/**
 * A resource URL as this module writes it, so a pre-filled URL encoded differently (an agent's
 * unescaped space, say) still names the calendar the picker lists.
 */
const canonicalResourceUrl = (resourceUrl: string): string | undefined => {
  try {
    const url = new URL(resourceUrl);
    if (url.origin !== RESOURCE_ORIGIN || url.search || url.hash) return undefined;
    if (url.pathname === "/account") return ACCOUNT_URL;
    const match = /^\/calendar\/([^/]+)$/.exec(url.pathname);
    return match ? calendarUrl(decodeURIComponent(match[1])) : undefined;
  } catch {
    return undefined;
  }
};

const toItem = (
  calendar: ConfiguratorOption,
  accepted: readonly string[] | undefined,
): ConfiguratorUIHierarchyItem => {
  const selectable = acceptsPattern(accepted, CALENDAR_PATTERN);
  return {
    id: calendarUrl(calendar.value),
    title: calendar.title,
    kind: "leaf",
    subtitle: calendar.subtitle,
    selectable,
    unselectableReason: selectable ? undefined : "Only the whole account can be connected here.",
  };
};

export default {
  initial: { target: null },

  initialValuesFromResourceUrl({ resourceUrl }) {
    const target = canonicalResourceUrl(resourceUrl);
    return target ? { target } : {};
  },

  isReady({ values: { target }, acceptedResourceUrlPatterns }) {
    return typeof target === "string" && accepts(acceptedResourceUrlPatterns, target);
  },

  resourceUrl({ values: { target } }) {
    if (!target || !patternOf(target)) throw new Error("Choose all calendars or one calendar to connect.");
    return target;
  },

  render({ values: { target = null }, setValues, ui, acceptedResourceUrlPatterns: accepted }) {
    return <Section>
      <Field label="What to connect">
        <HierarchyPicker
          name="target"
          value={target}
          root={{
            id: ACCOUNT_URL,
            title: "your calendars",
            selectable: acceptsPattern(accepted, ACCOUNT_PATTERN),
            subtitle: "Events and busy time across every calendar of this account, including calendars added later",
          }}
          loadItems={async ({ query }) => ({
            items: (await ui.listCalendars(query)).map(calendar => toItem(calendar, accepted)),
          })}
          loadItem={async id => {
            const calendar = (await ui.listCalendars("")).find(candidate => calendarUrl(candidate.value) === id);
            return calendar ? toItem(calendar, accepted) : null;
          }}
          onChange={next => setValues({ target: next })}
          searchPlaceholder="Search calendars…"
        />
      </Field>
    </Section>;
  },
} satisfies ConfiguratorUISpec<CalDavCalendarConfiguratorRpc, CalDavCalendarConfiguratorValues>;
