import { describe, expect, it, vi } from "vitest";

vi.mock("@gadgets/configurator-ui", () => ({
  h: (component: unknown, props: unknown, ...children: unknown[]) => ({ component, props: props ?? {}, children }),
  Field: "Field",
  HierarchyPicker: "HierarchyPicker",
  Notice: "Notice",
  Section: "Section",
}));
import { CalDavSubscriptionConfiguratorUI } from "../src/caldav";
import {
  CALDAV_ACCOUNT_RESOURCE,
  CALDAV_CALENDAR_RESOURCE,
  parseResourceUrl,
  SUPPORTED_RESOURCES,
  toAccountResourceUrl,
  toCalendarResourceUrl,
  toSubscriptionResourceUrl,
} from "../src/resource";
import calendarSpec from "../src/configurator/caldav-calendar-configurator-ui";
import subscriptionSpec from "../src/configurator/caldav-subscription-configurator-ui";

const ACCOUNT = CALDAV_ACCOUNT_RESOURCE.urlPattern;
const CALENDAR = CALDAV_CALENDAR_RESOURCE.urlPattern;

const CALENDARS = [
  { value: "home", title: "Home" },
  { value: "shared one", title: "Shared", subtitle: "Read-only" },
];
const ui = {
  listCalendars: async (query: string) => CALENDARS.filter(calendar => calendar.title.toLowerCase().includes(query)),
};

type Element = { component: unknown; props: Record<string, any>; children: unknown[] };

/** The picker element the calendar configurator renders. */
function picker(accepted?: readonly string[], target: string | null = null): Element {
  const find = (node: unknown): Element | undefined => {
    if (!node || typeof node !== "object") return undefined;
    const element = node as Element;
    if (element.component === "HierarchyPicker") return element;
    return element.children?.map(find).find(Boolean);
  };
  return find(calendarSpec.render({
    values: { target }, ui, acceptedResourceUrlPatterns: accepted,
    setValues() {}, clearFields() {}, ensureResources: async () => true,
  }))!;
}

const prefill = (resourceUrl: string) => calendarSpec.initialValuesFromResourceUrl({
  resourceUrl, resourceUrlPattern: ACCOUNT, ui,
});

describe("calendar account card", () => {
  it("groups the one-calendar type onto the account's card without changing either pattern", () => {
    expect(ACCOUNT).toBe("https://caldav.local/account");
    expect(CALENDAR).toBe("https://caldav.local/calendar/:calendarId");
    expect(CALDAV_CALENDAR_RESOURCE.groupedWith).toBe(ACCOUNT);
    expect(CALDAV_ACCOUNT_RESOURCE.groupedWith).toBeUndefined();
    expect(SUPPORTED_RESOURCES.filter(resource => !resource.groupedWith).map(resource => resource.urlPattern))
      .toEqual([ACCOUNT, "https://caldav.local/subscription"]);
  });

  it("needs a choice before it is ready", () => {
    expect(calendarSpec.isReady({ values: { target: null } })).toBe(false);
    expect(calendarSpec.isReady({ values: { target: "https://caldav.local/calendar/" } })).toBe(false);
    expect(calendarSpec.isReady({ values: { target: "https://elsewhere.example/account" } })).toBe(false);
    expect(() => calendarSpec.resourceUrl({ values: { target: null }, ui })).toThrow(/Choose/);
  });

  // The module is transpiled on its own and cannot import ../resource.ts, so these keep its copy
  // of the URL shapes in step with the code that mints bindings.
  it.each([toAccountResourceUrl(), toCalendarResourceUrl("home"), toCalendarResourceUrl("shared one")])(
    "binds %s as itself, and pre-fills from it", async url => {
      expect(await prefill(url)).toEqual({ target: url });
      expect(calendarSpec.isReady({ values: { target: url }, acceptedResourceUrlPatterns: [ACCOUNT, CALENDAR] }))
        .toBe(true);
      const bound = await calendarSpec.resourceUrl({ values: { target: url }, ui });
      expect(bound).toBe(url);
      expect(() => parseResourceUrl(bound)).not.toThrow();
    });

  it("pre-fills a URL encoded otherwise as the id the picker lists, and nothing from a foreign one", async () => {
    expect(await prefill("https://caldav.local/calendar/shared one")).toEqual({ target: toCalendarResourceUrl("shared one") });
    expect(await prefill("https://caldav.local/subscription")).toEqual({});
    expect(await prefill("https://evil.example/account")).toEqual({});
    expect(await prefill("not a url")).toEqual({});
  });

  it("lists calendars under their resource URLs and finds a pre-filled one", async () => {
    const { props } = picker();
    expect(props.root).toMatchObject({ id: toAccountResourceUrl(), selectable: true });
    const page = await props.loadItems({ parentId: props.root.id, query: "", cursor: null });
    expect(page.items.map((item: { id: string }) => item.id))
      .toEqual([toCalendarResourceUrl("home"), toCalendarResourceUrl("shared one")]);
    expect(page.items[1]).toMatchObject({ title: "Shared", kind: "leaf", subtitle: "Read-only", selectable: true });
    expect((await props.loadItems({ parentId: props.root.id, query: "sha", cursor: null })).items).toHaveLength(1);
    expect(await props.loadItem(toCalendarResourceUrl("shared one"))).toMatchObject({ title: "Shared" });
    expect(await props.loadItem(toCalendarResourceUrl("gone"))).toBeNull();
  });

  it("offers only the types the Workshop accepts", async () => {
    const calendarOnly = picker([CALENDAR]).props;
    expect(calendarOnly.root.selectable).toBe(false);
    expect((await calendarOnly.loadItems({ parentId: "", query: "", cursor: null })).items[0].selectable).toBe(true);
    expect(calendarSpec.isReady({ values: { target: toAccountResourceUrl() }, acceptedResourceUrlPatterns: [CALENDAR] }))
      .toBe(false);

    const accountOnly = picker([ACCOUNT]).props;
    expect(accountOnly.root.selectable).toBe(true);
    const [item] = (await accountOnly.loadItems({ parentId: "", query: "", cursor: null })).items;
    expect(item.selectable).toBe(false);
    expect(item.unselectableReason).toMatch(/whole account/);
    expect(calendarSpec.isReady({
      values: { target: toCalendarResourceUrl("home") }, acceptedResourceUrlPatterns: [ACCOUNT],
    })).toBe(false);
  });
});

describe("subscription configurator", () => {
  it("is always ready and reports the one subscription URL", async () => {
    expect(subscriptionSpec.isReady()).toBe(true);
    await expect(new CalDavSubscriptionConfiguratorUI().resourceUrl()).resolves.toBe(toSubscriptionResourceUrl());
  });
});
