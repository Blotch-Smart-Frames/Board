import { signal } from '@angular/core';
import { fireEvent, render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { BookingWhen } from './booking-when';

/** London wall-clock time on 13 October 2026 (summer time). */
const at = (hour: number, minute = 0) => Date.UTC(2026, 9, 13, hour - 1, minute);

async function setUp({
  start = at(10, 30),
  end = at(11),
  now = at(10, 7),
  startLocked = false,
}: { start?: number; end?: number; now?: number; startLocked?: boolean } = {}) {
  const times = { start: signal(start), end: signal(end) };
  await render(
    `<app-booking-when [(start)]="start" [(end)]="end" timeZone="Europe/London" [now]="now" [startLocked]="startLocked" />`,
    { imports: [BookingWhen], componentProperties: { ...times, now, startLocked } },
  );
  return times;
}

const startTime = () => screen.getByRole('combobox', { name: 'Start time' });
const endTime = () => screen.getByRole('combobox', { name: 'End time' });
const active = () => document.getElementById(startTime().getAttribute('aria-activedescendant')!);

describe('BookingWhen', () => {
  it("names the year of a day in a year that isn't this one", async () => {
    await setUp({ start: Date.UTC(2027, 0, 5, 9), end: Date.UTC(2027, 0, 5, 10) });

    expect(screen.getByRole('button', { name: /^Start date:/ })).toHaveAccessibleName(
      'Start date: Tuesday, Jan 5, 2027',
    );
  });

  it('skips times gone by with the arrow keys, going round the list', async () => {
    const user = userEvent.setup();
    const times = await setUp();

    startTime().focus();
    await user.keyboard('{ArrowDown}');
    expect(startTime()).toHaveAttribute('aria-expanded', 'true');
    expect(active()).toHaveTextContent('10:30 AM');
    await user.keyboard('{ArrowUp}');
    expect(active()).toHaveTextContent('10:15 AM');
    // 10:00 AM and before are over: round to the end of the day.
    await user.keyboard('{ArrowUp}');
    expect(active()).toHaveTextContent('11:45 PM');
    await user.keyboard('{Enter}');

    expect(times.start()).toBe(at(23, 45));
    expect(times.end()).toBe(at(24, 15));
    expect(screen.getByRole('button', { name: /^End date:/ })).toHaveAccessibleName(
      'End date: Wednesday, Oct 14',
    );
  });

  it("doesn't start a meeting at a time gone by, however it's picked", async () => {
    const times = await setUp();

    fireEvent.click(startTime());
    const past = screen.getByRole('option', { name: '9:00 AM' });
    expect(past).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(past);

    expect(times.start()).toBe(at(10, 30));
  });

  it("lets a meeting under way keep a start that's gone by", async () => {
    const user = userEvent.setup();
    const times = await setUp({ start: at(9, 50), end: at(10, 20), startLocked: true });

    expect(startTime()).toBeDisabled();
    expect(screen.getByRole('button', { name: /^Start date:/ })).toBeDisabled();
    await user.click(endTime());
    await user.click(screen.getByRole('option', { name: /^11:00 AM/ }));

    expect(times.start()).toBe(at(9, 50));
    expect(times.end()).toBe(at(11));
  });

  it('steps on from the time it has, in a list opened by a click', async () => {
    const user = userEvent.setup();
    await setUp();

    await user.click(startTime());
    expect(startTime()).not.toHaveAttribute('aria-activedescendant');
    await user.keyboard('{ArrowDown}');
    expect(active()).toHaveTextContent('10:45 AM');
  });

  it('closes a list with Enter when nothing in it is highlighted, changing nothing', async () => {
    const user = userEvent.setup();
    const times = await setUp();

    await user.click(endTime());
    await user.keyboard('{Enter}');

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(times.end()).toBe(at(11));
  });

  it('keeps a start gone by out, typed by hand too', async () => {
    const user = userEvent.setup();
    const times = await setUp();

    await user.clear(startTime());
    // 9:00 AM is the first time that reads like it, and it's over.
    await user.type(startTime(), '9{Enter}');

    expect(times.start()).toBe(at(10, 30));
    expect(startTime()).toHaveValue('10:30 AM');
  });

  it('highlights the time that a time typed in full will be, and Enter takes it as Tab does', async () => {
    const user = userEvent.setup();
    // Tomorrow, so midnight hasn't gone by.
    const times = await setUp({ start: at(34, 30), end: at(35) });

    await user.clear(startTime());
    // "12" is noon, not the 12:00 AM that comes first in the list.
    await user.type(startTime(), '12');
    expect(active()).toHaveTextContent('12:00 PM');
    await user.keyboard('{Enter}');

    expect(times.start()).toBe(at(36));
    expect(times.end()).toBe(at(36, 30));
  });

  it('keeps the times it has when they are typed again, on the night the clocks go back', async () => {
    const user = userEvent.setup();
    // 1:00 to 1:30 AM British Summer Time, before the clocks go back and 1:00 to 2:00 AM comes round again.
    const start = Date.UTC(2026, 9, 25, 0, 0);
    const end = Date.UTC(2026, 9, 25, 0, 30);
    const times = await setUp({ start, end, now: Date.UTC(2026, 9, 24, 12) });
    expect(endTime()).toHaveValue('1:30 AM');

    await user.clear(endTime());
    await user.type(endTime(), '1:30');
    await user.tab();
    await user.clear(startTime());
    await user.type(startTime(), '1:00{Enter}');

    expect(times.start()).toBe(start);
    expect(times.end()).toBe(end);
  });

  it("takes Enter in a time box with its list closed as the box's, not the form's", async () => {
    const times = await setUp();

    expect(fireEvent.keyDown(startTime(), { key: 'Enter' })).toBe(false);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(times.start()).toBe(at(10, 30));
  });

  it("leaves an end typed before the start on its day when the next day's would be too long", async () => {
    const user = userEvent.setup();
    const times = await setUp();

    await user.clear(endTime());
    // 10:00 AM tomorrow is over 12 hours on, so it's 10:00 AM today, for the form to refuse.
    await user.type(endTime(), '10');
    await user.tab();

    expect(times.end()).toBe(at(10));
  });

  it('opens the list of ends at its top when the end is not after the start', async () => {
    const user = userEvent.setup();
    await setUp({ start: at(11), end: at(10, 30) });

    await user.click(endTime());

    const list = screen.getByRole('listbox', { name: 'End times' });
    expect(list.querySelector('[aria-selected="true"]')).toBeNull();
    expect(list.scrollTop).toBe(0);
  });

  it('keeps the day when the day picked is picked again', async () => {
    const user = userEvent.setup();
    const times = await setUp();

    await user.click(screen.getByRole('button', { name: /^Start date:/ }));
    await user.click(screen.getByRole('gridcell', { name: '13' }));

    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(times.start()).toBe(at(10, 30));
  });

  it('lets go of a time being typed with Escape, once its list has closed', async () => {
    const user = userEvent.setup();
    await setUp();

    await user.clear(startTime());
    await user.type(startTime(), '2pm');
    // A press somewhere that takes no focus closes the list, leaving what's typed.
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(startTime()).toHaveValue('2pm');

    expect(fireEvent.keyDown(startTime(), { key: 'Escape' })).toBe(false);
    expect(startTime()).toHaveValue('10:30 AM');
    // With nothing open or typed, Escape is the dialog's.
    expect(fireEvent.keyDown(startTime(), { key: 'Escape' })).toBe(true);
  });

  it('closes what it opened when focus leaves for nowhere', async () => {
    const user = userEvent.setup();
    await setUp();

    const date = screen.getByRole('button', { name: /^Start date:/ });
    await user.click(date);
    fireEvent.focusOut(date);

    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it('opens one panel at a time', async () => {
    const user = userEvent.setup();
    await setUp();

    await user.click(screen.getByRole('button', { name: /^Start date:/ }));
    expect(screen.getByRole('grid')).toBeInTheDocument();
    await user.click(endTime());

    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(screen.getByRole('listbox', { name: 'End times' })).toBeInTheDocument();
    await user.click(endTime());
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
  });
});
