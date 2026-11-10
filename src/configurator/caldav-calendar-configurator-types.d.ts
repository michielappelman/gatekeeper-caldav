/**
 * One calendar the picker lists. Local so server code can import configurator types without
 * pulling `@gadgets/configurator-ui`'s global `JSX`.
 */
export type ConfiguratorOption = {
  /** The calendar's id, as its resource URL carries it. */
  value: string;
  title: string;
  subtitle?: string;
  meta?: string;
};

export type CalDavCalendarConfiguratorValues = {
  /** The chosen resource URL: the whole account's, or one calendar's. Null when nothing is chosen. */
  target?: string | null;
};

export interface CalDavCalendarConfiguratorRpc {
  /** Lists the connected account's event calendars whose name matches `query`. */
  listCalendars(query: string): Promise<ConfiguratorOption[]>;
}
