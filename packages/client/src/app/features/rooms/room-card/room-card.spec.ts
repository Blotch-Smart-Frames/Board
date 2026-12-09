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

describe('RoomCard', () => {
  it("shows the room's seats, location and equipment", async () => {
    await render(RoomCard, { inputs: { room } });

    expect(screen.getByRole('heading', { name: 'Boardroom' })).toBeInTheDocument();
    expect(screen.getByText(/Seats 8/)).toHaveTextContent('Seats 8 · 2nd floor');
    expect(screen.getByRole('list', { name: 'Equipment' })).toHaveTextContent('Display');
    expect(screen.getByText('Video calls')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('leaves out an unset location and empty equipment list', async () => {
    await render(RoomCard, { inputs: { room: { ...room, floor: null, amenities: [] } } });

    expect(screen.getByText(/Seats 8/).textContent?.trim()).toBe('Seats 8');
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });

  it('lets admins edit and delete the room', async () => {
    const user = userEvent.setup();
    const edit = vi.fn();
    const remove = vi.fn();
    await render(RoomCard, { inputs: { room, canManage: true }, on: { edit, remove } });

    await user.click(screen.getByRole('button', { name: 'Edit Boardroom' }));
    // Assistive tech's synthetic click (detail 0) confirms without a hold.
    fireEvent.click(screen.getByRole('button', { name: 'Hold to delete Boardroom' }), {
      detail: 0,
    });

    expect(edit).toHaveBeenCalledTimes(1);
    expect(remove).toHaveBeenCalledTimes(1);
  });
});
