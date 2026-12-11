import { provideRouter } from '@angular/router';
import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import type { Booking, BookingStatus } from '../../../shared/types/board';
import { BookingDetailsDialog } from './booking-details-dialog';

function booking(
  fields: { title?: string; status?: BookingStatus; source?: Booking['source'] } = {},
): Booking {
  return {
    id: 'b1',
    title: fields.title ?? 'Design review',
    organizer: { uid: 'bob', name: 'Bob', email: null },
    status: fields.status ?? 'confirmed',
    source: fields.source ?? 'board',
    agenda: null,
    actionItems: [],
  } as unknown as Booking;
}

async function open(shown: Booking) {
  const view = await render(BookingDetailsDialog, { providers: [provideRouter([])] });
  view.fixture.componentInstance.open({ booking: shown, when: 'Tuesday, October 13, 11:00 AM' });
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return view;
}

describe('BookingDetailsDialog', () => {
  it('shows who has the room and when, and closes', async () => {
    const user = userEvent.setup();
    await open(booking());

    expect(await screen.findByRole('heading', { name: 'Design review' })).toBeInTheDocument();
    expect(screen.getByText('Tuesday, October 13, 11:00 AM')).toBeInTheDocument();
    expect(screen.getByText('Booked by Bob')).toBeInTheDocument();
    expect(screen.queryByText(/Google Calendar|Ended early/)).not.toBeInTheDocument();

    // The dialog's corner X is named Close too, so use the footer's button.
    const footer = document.querySelector<HTMLElement>('[data-slot="dialog-footer"]');
    if (!footer) throw new Error('The dialog has no footer');
    await user.click(within(footer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('sends people to Google Calendar for a meeting from there', async () => {
    await open(booking({ source: 'google' }));

    expect(await screen.findByText('Booked by Bob in Google Calendar')).toBeInTheDocument();
    expect(screen.getByText('Change it in Google Calendar.')).toBeInTheDocument();
  });

  it('says when a meeting ended early, and names one without a title', async () => {
    await open(booking({ title: '', status: 'ended' }));

    expect(await screen.findByRole('heading', { name: 'Untitled meeting' })).toBeInTheDocument();
    expect(screen.getByText('Ended early.')).toBeInTheDocument();
  });
});
