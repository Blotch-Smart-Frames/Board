import { render, screen } from '@testing-library/angular';
import { RoomSkeleton } from './room-skeleton';

describe('RoomSkeleton', () => {
  it('stands in for the calendar in the week view', async () => {
    const { container } = await render(RoomSkeleton, { inputs: { view: 'week' } });

    expect(screen.getByRole('status', { name: 'Loading room' })).toBeInTheDocument();
    expect(container.querySelector('app-booking-list-skeleton')).toBeNull();
  });

  it('stands in for the bookings in the list view', async () => {
    const { container } = await render(RoomSkeleton, { inputs: { view: 'day' } });

    expect(screen.getByRole('status', { name: 'Loading room' })).toBeInTheDocument();
    expect(container.querySelectorAll('app-booking-list-skeleton li')).toHaveLength(3);
  });
});
