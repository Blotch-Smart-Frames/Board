import { render, screen } from '@testing-library/angular';
import { RoomStatusBadge } from './room-status-badge';

describe('RoomStatusBadge', () => {
  it.each([
    ['free', 'Free until 2:00 PM', 'bg-emerald-100'],
    ['busy', 'Busy until 3:30 PM', 'bg-rose-100'],
    ['check-in', 'Check in by 9:10 AM', 'bg-amber-100'],
  ] as const)('shows a %s room in words and color', async (tone, label, color) => {
    await render(RoomStatusBadge, { inputs: { status: { tone, label } } });
    expect(screen.getByText(label)).toHaveClass(color);
  });
});
