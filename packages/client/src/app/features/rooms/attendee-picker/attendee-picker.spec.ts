import { BrnComboboxMultiple } from '@spartan-ng/brain/combobox';
import { By } from '@angular/platform-browser';
import { render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import type { AttendeeChoice } from '../data/attendees';
import { AttendeePicker } from './attendee-picker';

const PEOPLE: AttendeeChoice[] = [
  { uid: 'u-bob', name: 'Bob Builder', email: 'bob@example.com' },
  { uid: 'u-cat', name: 'Cat Stevens', email: 'cat@stevens.org' },
  // A member whose profile has no address.
  { uid: 'u-dee', name: 'Dee', email: null },
];

async function setUp(value: AttendeeChoice[] = []) {
  const view = await render(AttendeePicker, {
    inputs: { people: PEOPLE, value, ariaLabel: 'Attendees' },
  });
  const picked = () => view.fixture.componentInstance.value();
  return { ...view, picked, input: screen.getByRole('combobox', { name: 'Attendees' }) };
}

/** The options left after the search; the list hides the rest with CSS jsdom doesn't load. */
const options = () =>
  screen
    .queryAllByRole('option')
    .filter((option) => !option.hasAttribute('data-hidden'))
    .map((option) => option.textContent?.trim());

describe('AttendeePicker', () => {
  it('finds members by name or address', async () => {
    const user = userEvent.setup();
    const { input } = await setUp();

    await user.type(input, 'stevens');
    expect(options()).toEqual([expect.stringContaining('Cat Stevens')]);
    await user.clear(input);
    await user.type(input, 'example.com');
    expect(options()).toEqual([expect.stringContaining('Bob Builder')]);
  });

  it('offers anyone else by address, and says how when nothing matches', async () => {
    const user = userEvent.setup();
    const { input, picked } = await setUp();

    await user.type(input, 'nobody');
    expect(options()).toEqual([]);
    expect(screen.getByRole('listbox')).toHaveAttribute('data-empty');
    expect(screen.getByText('Type an email address to add someone else.')).toBeInTheDocument();

    await user.keyboard('@elsewhere.io');
    expect(options()).toEqual(['Add nobody@elsewhere.io']);
    await user.keyboard('{Enter}');
    expect(picked()).toEqual([
      { uid: null, name: 'nobody@elsewhere.io', email: 'nobody@elsewhere.io' },
    ]);
  });

  it("shows a guest who's already picked as picked, not as one to add", async () => {
    const user = userEvent.setup();
    const guest = { uid: null, name: 'guest@example.com', email: 'guest@example.com' };
    const { input, picked } = await setUp([guest]);

    await user.click(input);
    await user.keyboard('Guest@Example.com');
    expect(options()).toEqual(['guest@example.com']);
    expect(screen.getByRole('option', { name: 'guest@example.com' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    // Choosing it again takes them off, as for a member.
    await user.keyboard('{Enter}');
    expect(picked()).toEqual([]);
  });

  it('takes a list cleared as nobody picked', async () => {
    const { fixture, picked } = await setUp([PEOPLE[0]!]);

    fixture.debugElement
      .query(By.css('hlm-combobox-multiple'))
      .injector.get(BrnComboboxMultiple)
      .resetValue();

    expect(picked()).toEqual([]);
  });

  it('stops at the most a meeting can list', async () => {
    const user = userEvent.setup();
    const guests = Array.from({ length: 50 }, (_, i) => ({
      uid: null,
      name: `guest${i}@example.com`,
      email: `guest${i}@example.com`,
    }));
    const { input } = await setUp(guests);

    expect(screen.getByText("That's the most a meeting can list: 50 people.")).toBeVisible();
    expect(input).toHaveAttribute('placeholder', '');
    await user.type(input, 'Bob');
    expect(screen.getByRole('option', { name: /Bob Builder/ })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });
});
