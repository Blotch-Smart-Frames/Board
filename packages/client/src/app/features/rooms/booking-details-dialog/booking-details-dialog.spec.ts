import { provideRouter } from '@angular/router';
import { render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { provideMarkdown } from 'ngx-markdown';
import type { Booking, BookingStatus } from '../../../shared/types/board';
import { BookingDetailsDialog } from './booking-details-dialog';

function booking(
  fields: Partial<Pick<Booking, 'title' | 'status' | 'source' | 'description' | 'attendees'>> = {},
): Booking {
  return {
    id: 'b1',
    title: 'Design review',
    organizer: { uid: 'bob', name: 'Bob', email: null },
    status: 'confirmed' satisfies BookingStatus,
    source: 'board',
    agenda: null,
    actionItems: [],
    ...fields,
  } as unknown as Booking;
}

async function open(shown: Booking) {
  const view = await render(BookingDetailsDialog, {
    providers: [provideRouter([]), provideMarkdown()],
  });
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
    expect(screen.queryByRole('region', { name: 'Attendees' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Description' })).not.toBeInTheDocument();

    // The dialog's corner X is named Close too, so use the footer's button.
    const footer = document.querySelector<HTMLElement>('[data-slot="dialog-footer"]');
    if (!footer) throw new Error('The dialog has no footer');
    await user.click(within(footer).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it("lists who's coming, and shows the description as Markdown", async () => {
    await open(
      booking({
        attendees: [
          { uid: 'ada', name: 'Ada', email: 'ada@example.com' },
          { uid: null, name: 'guest@example.com', email: 'guest@example.com' },
        ],
        description: '## Agenda\n\n- Wins\n- **Risks**',
      }),
    );

    const attendees = await screen.findByRole('region', { name: 'Attendees' });
    const people = within(attendees).getAllByRole('listitem');
    expect(people.map((person) => person.textContent?.trim())).toEqual([
      'Ada',
      'guest@example.com External',
    ]);
    expect(people[0]).toHaveAttribute('title', 'ada@example.com');
    expect(people[1]).toHaveAttribute('title', 'guest@example.com, from outside the organization');

    const description = screen.getByRole('region', { name: 'Description' });
    expect(await within(description).findByRole('heading', { name: 'Agenda' })).toBeInTheDocument();
    expect(within(description).getByText('Risks').tagName).toBe('STRONG');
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
