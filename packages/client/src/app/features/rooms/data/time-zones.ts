/** The browser's IANA time zone, e.g. `Europe/London`. */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Every IANA time zone the browser knows, with `selected` added at the top
 * when it isn't one of them (e.g. `UTC`, or a zone an older browser lacks), so
 * the current value always shows.
 */
export function timeZoneOptions(selected: string): string[] {
  const zones = Intl.supportedValuesOf('timeZone');
  return zones.includes(selected) ? zones : [selected, ...zones];
}
