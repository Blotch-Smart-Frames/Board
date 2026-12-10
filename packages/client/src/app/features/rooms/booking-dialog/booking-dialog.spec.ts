import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { BookingDialog, type BookingRequest } from './booking-dialog';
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
    expect(screen.getByLabelText('Date')).toHaveValue('2026-10-13');
    expect(screen.getByLabelText('Start')).toHaveValue('10:00');
    expect(screen.getByLabelText('End')).toHaveValue('10:30');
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
      expect(screen.getByLabelText('Date')).toHaveValue('2026-10-14');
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
});
