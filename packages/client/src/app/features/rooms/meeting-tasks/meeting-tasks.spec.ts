import { provideRouter } from '@angular/router';
import { render, screen, within } from '@testing-library/angular';
import type { Booking } from '../../../shared/types/board';
import { MeetingTasks } from './meeting-tasks';

const booking = (fields: Partial<Booking>) => ({ id: 'b1', ...fields }) as Booking;

async function setUp(fields: Partial<Booking>) {
  return render(MeetingTasks, {
    inputs: { booking: booking(fields) },
    providers: [provideRouter([])],
  });
}

describe('MeetingTasks', () => {
  it('lists the agenda and the action items, linking to their boards', async () => {
    await setUp({
      agenda: {
        boardId: 'board1',
        items: [
          { taskId: 't1', title: 'Roadmap' },
          { taskId: 't2', title: 'Hiring' },
        ],
        showOnDisplay: false,
      },
      actionItems: [{ boardId: 'board2', taskId: 't9', title: 'Send the notes' }],
    });

    const agenda = screen.getByRole('list', { name: 'Agenda' });
    expect(
      within(agenda)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['Roadmap', 'Hiring']);
    expect(screen.getByRole('link', { name: 'Open board' })).toHaveAttribute(
      'href',
      '/board/board1',
    );
    expect(screen.getByRole('link', { name: 'Send the notes' })).toHaveAttribute(
      'href',
      '/board/board2',
    );
  });

  it('shows nothing for an agenda without tasks, or a meeting without either', async () => {
    const { rerender } = await setUp({
      agenda: { boardId: 'board1', items: [], showOnDisplay: false },
      actionItems: [],
    });
    expect(screen.queryByRole('list')).not.toBeInTheDocument();

    await rerender({ inputs: { booking: booking({ agenda: null }) } });
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
  });
});
