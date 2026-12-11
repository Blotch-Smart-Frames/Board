import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { BookingDialog, type BookingEdit, type BookingRequest } from './booking-dialog';
import type { BookingSlotDraft } from '../data/room-time';

const SLOT: BookingSlotDraft = { date: '2026-10-13', start: '10:00', end: '10:30' };

async function open(
  slot: BookingSlotDraft = SLOT,
  saveHandler: (booking: BookingRequest) => Promise<unknown> = vi.fn().mockResolvedValue('b1'),
) {
  const view = await render(BookingDialog, {
    inputs: { roomName: 'Boardroom', timeZone: 'Europe/London', saveHandler },
  });
  view.fixture.componentInstance.open(slot);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, saveHandler };
}

describe('BookingDialog', () => {
  it('shows the room, the time zone and the suggested slot', async () => {
    await open();

    expect(await screen.findByRole('heading', { name: 'Book Boardroom' })).toBeInTheDocument();
    expect(screen.getByText('Times are in Europe/London.')).toBeInTheDocument();
    expect(screen.getByLabelText("What's it for?")).toHaveValue('');
    expect(screen.getByLabelText('Date')).toHaveTextContent('Tue, Oct 13, 2026');
    expect(screen.getByLabelText('Start')).toHaveValue('10:00');
    expect(screen.getByLabelText('End')).toHaveValue('10:30');
  });

  it('needs a date again when the chosen day is picked again', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(await screen.findByLabelText('Date'));
    await user.click(await screen.findByRole('gridcell', { name: '13' }));

    expect(screen.getByLabelText('Date')).toHaveTextContent('Pick a date');
    expect(screen.getByRole('button', { name: 'Book' })).toBeDisabled();
  });

  it("books the slot in the office's time zone and closes", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText("What's it for?"), '  Planning  ');
    await user.click(screen.getByRole('button', { name: 'Book' }));

    // 10:00 in London on 13 October is 09:00 UTC (summer time).
    expect(saveHandler).toHaveBeenCalledWith({
      title: 'Planning',
      start: Date.UTC(2026, 9, 13, 9, 0),
      end: Date.UTC(2026, 9, 13, 9, 30),
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Book Boardroom' })).not.toBeInTheDocument(),
    );
  });

  it('needs the meeting to end after it starts', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({ date: '2026-10-13', start: '11:00', end: '10:00' });

    expect(await screen.findByText('The meeting must end after it starts')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book' })).toBeDisabled();
    await user.type(screen.getByLabelText("What's it for?"), '{Enter}');
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('books a slot that runs to midnight, or past it, as ending the next day', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({ date: '2026-10-13', start: '23:45', end: '00:00' });

    expect(await screen.findByText('Ends the next day.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Book' }));

    // 23:45 on 13 October to midnight, in London's summer time.
    expect(saveHandler).toHaveBeenCalledWith({
      title: '',
      start: Date.UTC(2026, 9, 13, 22, 45),
      end: Date.UTC(2026, 9, 13, 23, 0),
    });
  });

  it('needs a date and times, and keeps the title short', async () => {
    await open({ date: '', start: '', end: '' });

    expect(await screen.findByRole('button', { name: 'Book' })).toBeDisabled();
    expect(screen.getByLabelText("What's it for?")).toHaveAttribute('maxlength', '120');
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
    async function reopenDuringSave(finish: Promise<unknown>) {
      const user = userEvent.setup();
      const view = await open(SLOT, vi.fn().mockReturnValueOnce(finish));
      await user.click(await screen.findByRole('button', { name: 'Book' }));
      view.fixture.componentInstance.close();
      view.fixture.componentInstance.open({ date: '2026-10-14', start: '09:00', end: '09:30' });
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
      expect(screen.getByLabelText('Date')).toHaveTextContent('Wed, Oct 14, 2026');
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

      expect(view.saveHandler).toHaveBeenLastCalledWith({
        title: '',
        start: Date.UTC(2026, 9, 14, 8, 0),
        end: Date.UTC(2026, 9, 14, 8, 30),
      });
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
          saveHandler,
          ...(cancelHandler && { cancelHandler }),
        },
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

    it('opens on the booking', async () => {
      await edit();

      expect(await screen.findByRole('heading', { name: 'Edit booking' })).toBeInTheDocument();
      expect(screen.getByLabelText("What's it for?")).toHaveValue('Planning');
      expect(screen.getByLabelText('Date')).toHaveTextContent('Tue, Oct 13, 2026');
      expect(screen.getByLabelText('Start')).toHaveValue('10:00');
      expect(screen.getByLabelText('End')).toHaveValue('10:30');
      expect(screen.getByLabelText('Start')).toBeEnabled();
      expect(close()).toBeEnabled();
      expect(hold()).toBeEnabled();
      expect(screen.queryByText(/only its end can change/)).not.toBeInTheDocument();
    });

    it('saves the changes, keeping a time left alone to the second', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await edit();

      const title = await screen.findByLabelText("What's it for?");
      await user.clear(title);
      await user.type(title, 'Roadmap');
      await user.clear(screen.getByLabelText('End'));
      await user.type(screen.getByLabelText('End'), '11:00');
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

    it('moves the booking to another day', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await edit();

      const date = await screen.findByLabelText('Date');
      await user.click(date);
      await user.click(await screen.findByRole('gridcell', { name: '14' }));
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(saveHandler).toHaveBeenCalledWith({
        title: 'Planning',
        start: Date.UTC(2026, 9, 14, 9, 0),
        end: Date.UTC(2026, 9, 14, 9, 30),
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

      expect(await screen.findByLabelText('End')).toHaveValue('01:00');
      expect(screen.getByText('Ends the next day.')).toBeInTheDocument();
      const date = screen.getByLabelText('Date');
      await user.click(date);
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

      expect(await screen.findByLabelText('Start')).toHaveValue('01:45');
      expect(screen.getByLabelText('End')).toHaveValue('01:15');
      expect(screen.queryByText('The meeting must end after it starts')).not.toBeInTheDocument();
      expect(screen.queryByText('Ends the next day.')).not.toBeInTheDocument();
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
      expect(screen.getByLabelText('Date')).toBeDisabled();
      expect(screen.getByLabelText('Start')).toBeDisabled();
      expect(screen.getByLabelText('End')).toBeEnabled();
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
