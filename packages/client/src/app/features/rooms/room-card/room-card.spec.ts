import { provideRouter } from '@angular/router';
import { fireEvent, render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { RoomCard } from './room-card';
import type { Room } from '../../../shared/types/board';

const room = {
  id: 'r1',
  name: 'Boardroom',
  capacity: 8,
  floor: '2nd floor',
  amenities: ['display', 'video-call'],
} as Room;

const providers = [provideRouter([])];

describe('RoomCard', () => {
  it("shows the room's seats, location and equipment", async () => {
    await render(RoomCard, { inputs: { room, officeId: 'hq' }, providers });

    expect(screen.getByRole('heading', { name: 'Boardroom' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Boardroom' })).toHaveAttribute('href', '/rooms/hq/r1');
    expect(screen.getByText(/Seats 8/)).toHaveTextContent('Seats 8 · 2nd floor');
    expect(screen.getByRole('list', { name: 'Facilities' })).toHaveTextContent('Display');
    expect(screen.getByText('Video calls')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Edit|delete|Door display/ }),
    ).not.toBeInTheDocument();
  });

  it("names the office's own facilities after the built-in ones", async () => {
    await render(RoomCard, {
      inputs: {
        room: { ...room, customFacilities: ['f-zoom', 'f-gone'] },
        officeId: 'hq',
        facilities: { 'f-zoom': 'Zoom Room' },
      },
      providers,
    });

    const badges = screen.getAllByRole('listitem').map((item) => item.textContent?.trim());
    expect(badges).toEqual(['Display', 'Video calls', 'Zoom Room']);
  });

  it('shows whether the room is free and lets anyone book it', async () => {
    const user = userEvent.setup();
    const book = vi.fn();
    await render(RoomCard, {
      inputs: { room, officeId: 'hq', status: { tone: 'busy', label: 'Busy until 3:30 PM' } },
      on: { book },
      providers,
    });

    expect(screen.getByText('Busy until 3:30 PM')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Book Boardroom' }));
    expect(book).toHaveBeenCalledTimes(1);
  });

  it('leaves out an unset location and empty equipment list', async () => {
    await render(RoomCard, {
      inputs: { room: { ...room, floor: null, amenities: [] }, officeId: 'hq' },
      providers,
    });

    expect(screen.getByText(/Seats 8/).textContent?.trim()).toBe('Seats 8');
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it("lets admins set up the room's door display, edit and delete the room", async () => {
    const user = userEvent.setup();
    const door = vi.fn();
    const edit = vi.fn();
    const remove = vi.fn();
    await render(RoomCard, {
      inputs: { room, officeId: 'hq', canManage: true },
      on: { door, edit, remove },
      providers,
    });

    await user.click(screen.getByRole('button', { name: 'Door display for Boardroom' }));
    expect(door).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Edit Boardroom' }));
    // Assistive tech's synthetic click (detail 0) confirms without a hold.
    fireEvent.click(screen.getByRole('button', { name: 'Hold to delete Boardroom' }), {
      detail: 0,
    });

    expect(edit).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
