import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { provideMarkdown } from 'ngx-markdown';
import {
  BookingDialog,
  type BookingEdit,
  type BookingRequest,
  type BookingSlot,
} from './booking-dialog';
import type { AttendeeChoice } from '../data/attendees';

/** 9:00 in London on 13 October (summer time). */
const NOW = Date.UTC(2026, 9, 13, 8, 0);
/** 10:00 to 10:30 in London on 13 October. */
const SLOT: BookingSlot = { start: Date.UTC(2026, 9, 13, 9, 0), end: Date.UTC(2026, 9, 13, 9, 30) };
const PEOPLE: AttendeeChoice[] = [
  { uid: 'u-bob', name: 'Bob Builder', email: 'bob@example.com' },
  { uid: 'u-cat', name: 'Cat Stevens', email: 'cat@example.com' },
];

async function open(
  slot: BookingSlot = SLOT,
  saveHandler: (booking: BookingRequest) => Promise<unknown> = vi.fn().mockResolvedValue('b1'),
) {
  const view = await render(BookingDialog, {
    inputs: {
      roomName: 'Boardroom',
      timeZone: 'Europe/London',
      now: NOW,
      people: PEOPLE,
      saveHandler,
    },
    providers: [provideMarkdown()],
  });
  view.fixture.componentInstance.open(slot);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, saveHandler };
}

const startDate = () => screen.getByRole('button', { name: /^Start date:/ });
const endDate = () => screen.getByRole('button', { name: /^End date:/ });
const startTime = () => screen.getByLabelText('Start time');
const endTime = () => screen.getByLabelText('End time');
const option = (name: RegExp) => screen.getByRole('option', { name });

describe('BookingDialog', () => {
  it('shows the room, the time zone and the suggested slot', async () => {
    await open();

    expect(await screen.findByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
    expect(screen.getByText('Times are in Europe/London.')).toBeInTheDocument();
    expect(screen.getByLabelText("What's it for?")).toHaveValue('');
    expect(startDate()).toHaveAccessibleName('Start date: Tuesday, Oct 13');
    expect(startTime()).toHaveValue('10:00 AM');
    expect(endDate()).toHaveAccessibleName('End date: Tuesday, Oct 13');
    expect(endTime()).toHaveValue('10:30 AM');
    expect(screen.getByLabelText('Attendees')).toHaveValue('');
    expect(screen.getByLabelText('Description')).toHaveValue('');
  });

  it("books the slot in the office's time zone and closes", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText("What's it for?"), '  Planning  ');
    await user.click(screen.getByRole('button', { name: 'Book' }));

    // 10:00 in London on 13 October is 09:00 UTC (summer time).
    expect(saveHandler).toHaveBeenCalledWith({ title: 'Planning', ...SLOT });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Book Boardroom' })).not.toBeInTheDocument(),
    );
  });

  it("opens a day's month under the start, and moves the meeting there whole", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.click(startDate());
    expect(startDate()).toHaveAttribute('aria-expanded', 'true');
    // Nothing before today.
    expect(screen.getByRole('gridcell', { name: '12' })).toBeDisabled();
    await user.click(screen.getByRole('gridcell', { name: '14' }));

    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
    expect(startDate()).toHaveAccessibleName('Start date: Wednesday, Oct 14');
    expect(endDate()).toHaveAccessibleName('End date: Wednesday, Oct 14');
    await user.click(screen.getByRole('button', { name: 'Book' }));
    expect(saveHandler).toHaveBeenCalledWith({
      title: '',
      start: Date.UTC(2026, 9, 14, 9, 0),
      end: Date.UTC(2026, 9, 14, 9, 30),
    });
  });

  it('lists start times by the quarter hour, greying out those gone by, and keeps the length', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.click(startTime());
    expect(screen.getByRole('listbox', { name: 'Start times' })).toBeInTheDocument();
    expect(option(/^8:45 AM$/)).toHaveAttribute('aria-disabled', 'true');
    expect(option(/^9:00 AM$/)).not.toHaveAttribute('aria-disabled');
    expect(option(/^10:00 AM$/)).toHaveAttribute('aria-selected', 'true');
    await user.click(option(/^11:15 AM$/));

    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(startTime()).toHaveValue('11:15 AM');
    expect(endTime()).toHaveValue('11:45 AM');
    await user.click(screen.getByRole('button', { name: 'Book' }));
    expect(saveHandler).toHaveBeenCalledWith({
      title: '',
      start: Date.UTC(2026, 9, 13, 10, 15),
      end: Date.UTC(2026, 9, 13, 10, 45),
    });
  });

  it('lists end times with how long the meeting would be, into the next day', async () => {
    const user = userEvent.setup();
    // 9:00 PM to 9:30 PM.
    await open({ start: Date.UTC(2026, 9, 13, 20, 0), end: Date.UTC(2026, 9, 13, 20, 30) });

    await user.click(endTime());
    const list = screen.getByRole('listbox', { name: 'End times' });
    const options = within(list).getAllByRole('option');
    expect(options[0]).toHaveTextContent('9:15 PM15 min');
    // Up to 12 hours: 9:00 AM the next day.
    expect(options.at(-1)).toHaveTextContent('9:00 AM12 hr');
    await user.click(option(/^1:00 AM/));

    expect(endTime()).toHaveValue('1:00 AM');
    expect(endDate()).toHaveAccessibleName('End date: Wednesday, Oct 14');
  });

  it('takes a time typed by hand, and an end before the start as the next day', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.clear(startTime());
    await user.type(startTime(), '2pm{Enter}');
    expect(startTime()).toHaveValue('2:00 PM');
    expect(endTime()).toHaveValue('2:30 PM');
    // Enter takes the time, rather than booking.
    expect(saveHandler).not.toHaveBeenCalled();

    await user.clear(endTime());
    await user.type(endTime(), '0130');
    await user.tab();
    expect(endTime()).toHaveValue('1:30 AM');
    expect(endDate()).toHaveAccessibleName('End date: Wednesday, Oct 14');

    await user.click(screen.getByRole('button', { name: 'Book' }));
    expect(saveHandler).toHaveBeenCalledWith({
      title: '',
      start: Date.UTC(2026, 9, 13, 13, 0),
      end: Date.UTC(2026, 9, 14, 0, 30),
    });
  });

  it('drops a typed time it can read no time in', async () => {
    const user = userEvent.setup();
    await open();

    await user.clear(startTime());
    await user.type(startTime(), 'soon');
    await user.tab();

    expect(startTime()).toHaveValue('10:00 AM');
  });

  it('moves through the list with the arrow keys, and Escape closes it but not the dialog', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(endTime());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();

    await user.keyboard('{ArrowDown}');
    expect(endTime()).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
    expect(endTime()).toHaveValue('11:00 AM');
  });

  it('closes what it opened when someone presses elsewhere', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(startDate());
    expect(screen.getByRole('grid')).toBeInTheDocument();
    await user.click(screen.getByLabelText("What's it for?"));
    expect(screen.queryByRole('grid')).not.toBeInTheDocument();
  });

  it('needs the meeting to end after it starts', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({ start: SLOT.end, end: SLOT.start });

    expect(await screen.findByText('The meeting must end after it starts')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book' })).toBeDisabled();
    await user.type(screen.getByLabelText("What's it for?"), '{Enter}');
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('needs the meeting to last no more than 12 hours', async () => {
    const user = userEvent.setup();
    // 9:00 PM to 9:30 PM.
    await open({ start: Date.UTC(2026, 9, 13, 20, 0), end: Date.UTC(2026, 9, 13, 20, 30) });

    // The end can be on its own day or the next, as 12 hours from 9:00 PM is.
    await user.click(endDate());
    expect(screen.getByRole('gridcell', { name: '15' })).toBeDisabled();
    await user.click(screen.getByRole('gridcell', { name: '14' }));

    expect(endDate()).toHaveAccessibleName('End date: Wednesday, Oct 14');
    expect(screen.getByText('A booking can be at most 12 hours long')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book' })).toBeDisabled();
  });

  it('keeps the title and description short', async () => {
    await open();

    expect(await screen.findByLabelText("What's it for?")).toHaveAttribute('maxlength', '120');
    fireEvent.input(screen.getByLabelText('Description'), { target: { value: 'x'.repeat(5001) } });
    expect(await screen.findByText('Keep the description under 5,000 characters')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Book' })).toBeDisabled();
  });

  it('books with a description and the people asked, members by id and guests by email', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    const attendees = screen.getByLabelText('Attendees');
    await user.type(attendees, 'bui');
    await user.click(await screen.findByRole('option', { name: /Bob Builder/ }));
    await user.type(attendees, 'Guest@Example.com');
    await user.click(await screen.findByRole('option', { name: 'Add guest@example.com External' }));
    // A member's address finds the member, not a guest.
    await user.type(attendees, 'cat@example.com');
    expect(screen.queryByRole('option', { name: /^Add/ })).not.toBeInTheDocument();
    await user.click(await screen.findByRole('option', { name: /Cat Stevens/ }));
    await user.type(screen.getByLabelText('Description'), '## Agenda');
    await user.click(screen.getByRole('button', { name: 'Book' }));

    expect(saveHandler).toHaveBeenCalledWith({
      title: '',
      ...SLOT,
      description: '## Agenda',
      attendees: [{ uid: 'u-bob' }, { email: 'guest@example.com' }, { uid: 'u-cat' }],
    });
  });

  it("shows the server's reason when it refuses", async () => {
    const user = userEvent.setup();
    await open(
      SLOT,
      vi.fn().mockRejectedValue({
        code: 'functions/failed-precondition',
        message: 'The room is already booked for part of that time.',
      }),
    );

    await user.click(await screen.findByRole('button', { name: 'Book' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The room is already booked for part of that time.',
    );
    expect(screen.getByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
  });

  describe('when reopened while a booking is still being made', () => {
    const LATER: BookingSlot = {
      start: Date.UTC(2026, 9, 14, 8, 0),
      end: Date.UTC(2026, 9, 14, 8, 30),
    };

    async function reopenDuringSave(finish: Promise<unknown>) {
      const user = userEvent.setup();
      const view = await open(SLOT, vi.fn().mockReturnValueOnce(finish));
      await user.click(await screen.findByRole('button', { name: 'Book' }));
      view.fixture.componentInstance.close();
      view.fixture.componentInstance.open(LATER);
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      return view;
    }

    it('keeps the new draft open when the earlier booking finishes', async () => {
      let finish!: () => void;
      const view = await reopenDuringSave(new Promise<void>((resolve) => (finish = resolve)));

      finish();
      await view.fixture.whenStable();

      expect(screen.getByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
      expect(startDate()).toHaveAccessibleName('Start date: Wednesday, Oct 14');
      expect(await screen.findByRole('button', { name: 'Book' })).toBeEnabled();
    });

    it('holds Book until the earlier booking finishes, then books the new draft', async () => {
      const user = userEvent.setup();
      let finish!: () => void;
      const view = await reopenDuringSave(new Promise<void>((resolve) => (finish = resolve)));

      // A second booking can't start while the first is still being made.
      expect(screen.getByRole('button', { name: 'Loading' })).toBeDisabled();

      finish();
      await view.fixture.whenStable();
      await user.click(await screen.findByRole('button', { name: 'Book' }));

      expect(view.saveHandler).toHaveBeenLastCalledWith({ title: '', ...LATER });
    });

    it("doesn't show the earlier booking's error in the new draft", async () => {
      let fail!: (error: unknown) => void;
      const view = await reopenDuringSave(new Promise((_resolve, reject) => (fail = reject)));

      fail({ code: 'functions/failed-precondition', message: 'Already booked.' });
      await view.fixture.whenStable();

      expect(await screen.findByRole('button', { name: 'Book' })).toBeEnabled();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    });
  });

  it('closes on cancel', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Book Boardroom' })).not.toBeInTheDocument(),
    );
  });

  describe('editing a booking', () => {
    /** 10:00 to 10:30 in London on 13 October, as a walk-up meeting would start: mid-minute. */
    const EDIT: BookingEdit = {
      bookingId: 'b1',
      title: 'Planning',
      start: Date.UTC(2026, 9, 13, 9, 0, 20),
      end: Date.UTC(2026, 9, 13, 9, 30, 20),
      description: 'Bring **numbers**',
      attendees: [
        { uid: 'u-bob', name: 'Bob Builder', email: 'bob@example.com' },
        { uid: null, name: 'guest@example.com', email: 'guest@example.com' },
      ],
      startLocked: false,
      canCancel: true,
    };

    async function edit(
      booking: BookingEdit = EDIT,
      {
        saveHandler = vi.fn().mockResolvedValue('b1'),
        cancelHandler = vi.fn().mockResolvedValue('b1'),
      }: {
        saveHandler?: (booking: BookingRequest) => Promise<unknown>;
        cancelHandler?: ((bookingId: string) => Promise<unknown>) | null;
      } = {},
    ) {
      const view = await render(BookingDialog, {
        inputs: {
          roomName: 'Boardroom',
          timeZone: 'Europe/London',
          now: NOW,
          people: PEOPLE,
          saveHandler,
          ...(cancelHandler && { cancelHandler }),
        },
        providers: [provideMarkdown()],
      });
      view.fixture.componentInstance.edit(booking);
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      return { ...view, saveHandler, cancelHandler };
    }

    const hold = () => screen.getByRole('button', { name: 'Hold to cancel booking' });
    // The dialog's corner X is named Close too, so look in the footer.
    const close = () => {
      const footer = document.querySelector<HTMLElement>('[data-slot="dialog-footer"]');
      if (!footer) throw new Error('The dialog has no footer');
      return within(footer).getByRole('button', { name: 'Close' });
    };
    const chips = () =>
      [...document.querySelectorAll('[data-slot="combobox-chip"]')].map((chip) =>
        chip.textContent?.trim(),
      );

    it('opens on the booking', async () => {
      await edit();

      expect(await screen.findByRole('heading', { name: 'Edit booking' })).toBeInTheDocument();
      expect(screen.getByLabelText("What's it for?")).toHaveValue('Planning');
      expect(startDate()).toHaveAccessibleName('Start date: Tuesday, Oct 13');
      expect(startTime()).toHaveValue('10:00 AM');
      expect(endTime()).toHaveValue('10:30 AM');
      expect(startTime()).toBeEnabled();
      expect(chips()).toEqual(['Bob Builder', 'guest@example.com External']);
      expect(screen.getByLabelText('Description')).toHaveValue('Bring **numbers**');
      expect(close()).toBeEnabled();
      expect(hold()).toBeEnabled();
      expect(screen.queryByText(/only its end can change/)).not.toBeInTheDocument();
    });

    it('saves the changes, keeping a time left alone to the second and details left alone out', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await edit();

      const title = await screen.findByLabelText("What's it for?");
      await user.clear(title);
      await user.type(title, 'Roadmap');
      await user.click(endTime());
      await user.click(option(/^11:00 AM/));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(saveHandler).toHaveBeenCalledWith({
        title: 'Roadmap',
        start: EDIT.start,
        end: Date.UTC(2026, 9, 13, 10, 0),
        bookingId: 'b1',
      });
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Edit booking' })).not.toBeInTheDocument(),
      );
    });

    it('sends a changed description and list of people', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await edit();

      const description = await screen.findByLabelText('Description');
      await user.clear(description);
      await user.type(description, 'New notes');
      await user.click(screen.getByRole('button', { name: 'Remove guest@example.com' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(saveHandler).toHaveBeenCalledWith({
        title: 'Planning',
        start: EDIT.start,
        end: EDIT.end,
        description: 'New notes',
        attendees: [{ uid: 'u-bob' }],
        bookingId: 'b1',
      });
    });

    it('moves a booking that runs past midnight to another day whole', async () => {
      const user = userEvent.setup();
      // 23:00 on 13 October to 01:00 on the 14th, in London.
      const { saveHandler } = await edit({
        ...EDIT,
        start: Date.UTC(2026, 9, 13, 22, 0),
        end: Date.UTC(2026, 9, 14, 0, 0),
      });

      expect(endTime()).toHaveValue('1:00 AM');
      expect(endDate()).toHaveAccessibleName('End date: Wednesday, Oct 14');
      await user.click(startDate());
      await user.click(await screen.findByRole('gridcell', { name: '15' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(saveHandler).toHaveBeenCalledWith({
        title: 'Planning',
        start: Date.UTC(2026, 9, 15, 22, 0),
        end: Date.UTC(2026, 9, 16, 0, 0),
        bookingId: 'b1',
      });
    });

    it('saves a booking in the hour the clocks go back over without moving it', async () => {
      const user = userEvent.setup();
      // 01:45 summer time to 01:15 winter time on 25 October: half an hour.
      const booking = {
        ...EDIT,
        start: Date.UTC(2026, 9, 25, 0, 45),
        end: Date.UTC(2026, 9, 25, 1, 15),
      };
      const { saveHandler } = await edit(booking);

      expect(startTime()).toHaveValue('1:45 AM');
      expect(endTime()).toHaveValue('1:15 AM');
      expect(endDate()).toHaveAccessibleName('End date: Sunday, Oct 25');
      expect(screen.queryByText('The meeting must end after it starts')).not.toBeInTheDocument();
      const title = screen.getByLabelText("What's it for?");
      await user.clear(title);
      await user.type(title, 'Retro');
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(saveHandler).toHaveBeenCalledWith({
        title: 'Retro',
        start: booking.start,
        end: booking.end,
        bookingId: 'b1',
      });
    });

    it('keeps the start of a meeting that is on now', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await edit({ ...EDIT, startLocked: true, canCancel: false });

      expect(await screen.findByText(/only its end can change/)).toBeInTheDocument();
      expect(startDate()).toBeDisabled();
      expect(startTime()).toBeDisabled();
      expect(endTime()).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Hold to cancel booking' })).toBeNull();

      await user.click(screen.getByRole('button', { name: 'Save' }));
      expect(saveHandler).toHaveBeenCalledWith({
        title: 'Planning',
        start: EDIT.start,
        end: EDIT.end,
        bookingId: 'b1',
      });
    });

    it("can't cancel without somewhere to send it", async () => {
      await edit(EDIT, { cancelHandler: null });

      expect(await screen.findByRole('button', { name: 'Save' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Hold to cancel booking' })).toBeNull();
    });

    it('cancels the booking when held, and closes', async () => {
      const { cancelHandler } = await edit();

      fireEvent.click(await screen.findByRole('button', { name: 'Hold to cancel booking' }), {
        detail: 0,
      });

      expect(cancelHandler).toHaveBeenCalledWith('b1');
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Edit booking' })).not.toBeInTheDocument(),
      );
    });

    it("says why it couldn't be cancelled", async () => {
      await edit(EDIT, {
        cancelHandler: vi.fn().mockRejectedValue({
          code: 'functions/failed-precondition',
          message: 'This meeting has started.',
        }),
      });

      fireEvent.click(await screen.findByRole('button', { name: 'Hold to cancel booking' }), {
        detail: 0,
      });

      expect(await screen.findByRole('alert')).toHaveTextContent('This meeting has started.');
      expect(hold()).toBeEnabled();
    });

    describe('when reopened while a cancel is still on its way', () => {
      async function reopenDuringCancel(finish: Promise<unknown>) {
        const view = await edit(EDIT, { cancelHandler: vi.fn().mockReturnValueOnce(finish) });
        fireEvent.click(await screen.findByRole('button', { name: 'Hold to cancel booking' }), {
          detail: 0,
        });
        expect(hold()).toBeDisabled();
        view.fixture.componentInstance.close();
        view.fixture.componentInstance.open(SLOT);
        view.fixture.detectChanges();
        await view.fixture.whenStable();
        return view;
      }

      it('leaves the new draft open when the cancel finishes', async () => {
        let finish!: () => void;
        const view = await reopenDuringCancel(new Promise<void>((resolve) => (finish = resolve)));

        finish();
        await view.fixture.whenStable();

        expect(screen.getByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
      });

      it("doesn't show the cancel's error in the new draft", async () => {
        let fail!: (error: unknown) => void;
        const view = await reopenDuringCancel(new Promise((_resolve, reject) => (fail = reject)));

        fail({ code: 'functions/failed-precondition', message: 'Already over.' });
        await view.fixture.whenStable();

        expect(screen.getByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
        expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      });
    });
  });
});
