import { signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { CdkDrag } from '@angular/cdk/drag-drop';
import type { Timestamp } from 'firebase/firestore';
import { fireEvent, render, screen } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { TaskCard } from './task-card';
import { BoardStore } from '../data/board.store';
import type { Task, Label, Collaborator } from '../../../shared/types/board';

function ts(date: Date): Timestamp {
  return { toDate: () => date } as Timestamp;
}

function fakeTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    listId: 'list-1',
    title: 'Write tests',
    order: 'a0',
    calendarSyncEnabled: false,
    archive: false,
    archivedAt: null,
    createdBy: 'u1',
    createdAt: {} as Timestamp,
    updatedAt: {} as Timestamp,
    ...overrides,
  };
}

function setup(task: Task, labels: Label[] = [], collaborators: Collaborator[] = []) {
  return {
    providers: [{ provide: BoardStore, useValue: { collaborators: signal(collaborators) } }],
    inputs: { task, labels },
  };
}

describe('TaskCard', () => {
  it('shows the task title', async () => {
    const { providers, inputs } = setup(fakeTask());
    await render(TaskCard, { providers, inputs });

    expect(screen.getByText('Write tests')).toBeInTheDocument();
  });

  it('renders resolved labels and the due date', async () => {
    const label: Label = {
      id: 'l1',
      name: 'Urgent',
      color: '#EF4444',
      order: 'a0',
      createdAt: {} as Timestamp,
      updatedAt: {} as Timestamp,
    };
    const { providers, inputs } = setup(
      fakeTask({ labelIds: ['l1'], dueDate: ts(new Date(2026, 5, 1)) }),
      [label],
    );
    await render(TaskCard, { providers, inputs });

    expect(screen.getByText('Urgent')).toBeInTheDocument();
    expect(screen.getByText('Jun 1')).toBeInTheDocument();
  });

  it('emits view when the card is clicked', async () => {
    const user = userEvent.setup();
    const onView = vi.fn();
    const { providers, inputs } = setup(fakeTask());
    await render(TaskCard, { providers, inputs, on: { view: onView } });

    await user.click(screen.getByRole('button', { name: /open task write tests/i }));

    expect(onView).toHaveBeenCalled();
  });

  it('shows the description, attachment count, and comment count when the task has them', async () => {
    const { providers, inputs } = setup(
      fakeTask({
        description: 'Investigate the flaky test suite.',
        attachments: [
          {
            id: 'a1',
            fileName: 'report.pdf',
            fileSize: 1,
            fileType: 'application/pdf',
            storagePath: 'p',
            downloadUrl: 'u',
            uploadedAt: 0,
          },
          {
            id: 'a2',
            fileName: 'logs.txt',
            fileSize: 1,
            fileType: 'text/plain',
            storagePath: 'p',
            downloadUrl: 'u',
            uploadedAt: 0,
          },
        ],
        commentCount: 5,
      }),
    );
    await render(TaskCard, { providers, inputs });

    expect(screen.getByText('Investigate the flaky test suite.')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument(); // attachment count
    expect(screen.getByText('5')).toBeInTheDocument(); // comment count
  });

  it('opens the task with the keyboard when Enter is pressed on the card', async () => {
    const user = userEvent.setup();
    const onView = vi.fn();
    const { providers, inputs } = setup(fakeTask());
    await render(TaskCard, { providers, inputs, on: { view: onView } });

    const card = screen.getByRole('button', { name: /open task write tests/i });
    card.focus();
    await user.keyboard('{Enter}');

    expect(onView).toHaveBeenCalled();
  });

  it('ignores the click that ends a drag of the card, and opens on the next one', async () => {
    const onView = vi.fn();
    const { providers } = setup(fakeTask());
    const { fixture } = await render(
      `<div cdkDrag><app-task-card [task]="task" (view)="onView($event)" /></div>`,
      {
        imports: [CdkDrag, TaskCard],
        providers,
        componentProperties: { task: fakeTask(), onView },
      },
    );
    const drag = fixture.debugElement.query(By.directive(CdkDrag)).injector.get(CdkDrag);
    const card = screen.getByRole('button', { name: /open task write tests/i });
    const event = new MouseEvent('mousemove');

    drag.started.emit({ source: drag, event });
    // Firefox clicks the card as it is dropped, which can come before the drag ends...
    fireEvent.click(card);
    drag.ended.emit({ source: drag, event, distance: { x: 0, y: 40 }, dropPoint: { x: 0, y: 40 } });
    // ...or, when the drop doesn't animate, straight after it.
    fireEvent.click(card);
    expect(onView).not.toHaveBeenCalled();

    await new Promise((resolve) => setTimeout(resolve));
    fireEvent.click(card);
    expect(onView).toHaveBeenCalledTimes(1);
  });

  it('renders assigned collaborators from the store', async () => {
    const collaborators: Collaborator[] = [
      { id: 'u1', email: 'alice@example.com', name: 'Alice', isOwner: false },
      { id: 'u2', email: 'bob@example.com', name: 'Bob', isOwner: false },
    ];
    const { providers, inputs } = setup(fakeTask({ assignedTo: ['u2'] }), [], collaborators);
    await render(TaskCard, { providers, inputs });

    // UserAvatar renders initials from the display name when no photoURL is provided.
    expect(screen.getByText('BO')).toBeInTheDocument();
    expect(screen.queryByText('AL')).not.toBeInTheDocument();
  });

  it('tints the card background with the task color when one is set', async () => {
    const { providers, inputs } = setup(fakeTask({ color: '#3B82F6' }));
    await render(TaskCard, { providers, inputs });

    const card = screen.getByRole('button', { name: /open task write tests/i });
    // Color tint is applied at 15% alpha as `#RRGGBB + '15'`.
    expect(card.style.backgroundColor).not.toBe('');
  });
});
