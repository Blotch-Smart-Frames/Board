import { browserTimeZone, timeZoneOptions } from './time-zones';

describe('time zones', () => {
  it("reads the browser's time zone", () => {
    expect(browserTimeZone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
  });

  it('lists IANA zones, keeping a known selection in place', () => {
    const options = timeZoneOptions('Europe/London');
    expect(options).toEqual(Intl.supportedValuesOf('timeZone'));
    expect(options).toContain('Europe/London');
  });

  it('adds an unlisted selection at the top', () => {
    const options = timeZoneOptions('Mars/Olympus_Mons');
    expect(options[0]).toBe('Mars/Olympus_Mons');
    expect(options.slice(1)).toEqual(Intl.supportedValuesOf('timeZone'));
  });
});
