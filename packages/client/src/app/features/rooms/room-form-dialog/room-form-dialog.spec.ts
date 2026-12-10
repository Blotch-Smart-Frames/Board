import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { RoomFormDialog } from './room-form-dialog';
import type { CreateRoomInput } from '../../../shared/types/board';

async function open(initial?: CreateRoomInput, saveHandler = vi.fn().mockResolvedValue(undefined)) {
  const view = await render(RoomFormDialog, {
    inputs: { heading: 'New room', submitLabel: 'Add room', saveHandler },
  });
  view.fixture.componentInstance.open(initial);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, saveHandler };
}

describe('RoomFormDialog', () => {
  it('starts with a four-seat room and no equipment', async () => {
    await open();

    expect(await screen.findByRole('heading', { name: 'New room' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(screen.getByLabelText('Seats')).toHaveValue(4);
    expect(screen.getByLabelText('Location')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Display' })).not.toBeChecked();
  });

  it('prefills an existing room', async () => {
    await open({ name: 'Boardroom', capacity: 12, floor: null, amenities: ['whiteboard'] });

    expect(await screen.findByLabelText('Name')).toHaveValue('Boardroom');
    expect(screen.getByLabelText('Seats')).toHaveValue(12);
    expect(screen.getByLabelText('Location')).toHaveValue('');
    expect(screen.getByRole('checkbox', { name: 'Whiteboard' })).toBeChecked();
  });

  it('saves the room, keeping equipment in a stable order', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText('Name'), ' Focus ');
    const seats = screen.getByLabelText('Seats');
    await user.clear(seats);
    await user.type(seats, '2');
    await user.type(screen.getByLabelText('Location'), ' 3rd floor ');
    await user.click(screen.getByRole('checkbox', { name: 'Phone' }));
    await user.click(screen.getByRole('checkbox', { name: 'Display' }));
    await user.click(screen.getByRole('button', { name: 'Add room' }));

    expect(saveHandler).toHaveBeenCalledWith({
      name: 'Focus',
      capacity: 2,
      floor: '3rd floor',
      amenities: ['display', 'phone'],
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New room' })).not.toBeInTheDocument(),
    );
  });

  it('clears equipment and saves a blank location as none', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({
      name: 'Boardroom',
      capacity: 12,
      floor: '  ',
      amenities: ['display', 'phone'],
    });

    await user.click(await screen.findByRole('checkbox', { name: 'Display' }));
    await user.type(screen.getByLabelText('Name'), '{Enter}');

    expect(saveHandler).toHaveBeenCalledWith({
      name: 'Boardroom',
      capacity: 12,
      floor: null,
      amenities: ['phone'],
    });
  });

  it('needs a name and a sensible number of seats', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({
      name: 'Boardroom',
      capacity: 12,
      floor: null,
      amenities: [],
    });

    const seats = await screen.findByLabelText('Seats');
    await user.clear(seats);
    await user.type(seats, '0');
    expect(await screen.findByText('A room seats at least 1 person')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add room' })).toBeDisabled();

    await user.clear(seats);
    await user.type(seats, '1001');
    expect(await screen.findByText('A room seats at most 1000 people')).toBeInTheDocument();

    await user.clear(seats);
    await user.type(seats, '5');
    await user.clear(screen.getByLabelText('Name'));
    expect(screen.getByRole('button', { name: 'Add room' })).toBeDisabled();
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('keeps the name and location within what can be saved', async () => {
    await open();

    expect(await screen.findByLabelText('Name')).toHaveAttribute('maxlength', '80');
    expect(screen.getByLabelText('Location')).toHaveAttribute('maxlength', '80');
  });

  it("doesn't take a name of only spaces", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText('Name'), '   ');
    await user.tab();

    expect(await screen.findByText('A name is required')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add room' })).toBeDisabled();
    await user.type(screen.getByLabelText('Name'), '{Enter}');
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('stays open with an error when saving fails', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await open(
      { name: 'Boardroom', capacity: 12, floor: null, amenities: [] },
      vi.fn().mockRejectedValue(new Error('offline')),
    );

    await user.click(await screen.findByRole('button', { name: 'Add room' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    consoleError.mockRestore();
  });

  describe('when reopened while a save is still running', () => {
    async function reopenDuringSave(finish: Promise<void>) {
      const user = userEvent.setup();
      const view = await open(
        { name: 'Boardroom', capacity: 8, floor: null, amenities: [] },
        vi.fn().mockReturnValueOnce(finish),
      );
      await user.click(await screen.findByRole('button', { name: 'Add room' }));
      view.fixture.componentInstance.close();
      view.fixture.componentInstance.open({
        name: 'Focus',
        capacity: 2,
        floor: null,
        amenities: [],
      });
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      return view;
    }

    it('keeps the new draft open when the earlier save finishes', async () => {
      let finish!: () => void;
      const view = await reopenDuringSave(new Promise<void>((resolve) => (finish = resolve)));

      finish();
      await view.fixture.whenStable();

      expect(screen.getByRole('heading', { name: 'New room' })).toBeInTheDocument();
      expect(screen.getByLabelText('Name')).toHaveValue('Focus');
      expect(screen.getByRole('button', { name: 'Add room' })).toBeEnabled();
    });

    it("doesn't show the earlier save's error in the new draft", async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      let fail!: (error: Error) => void;
      const view = await reopenDuringSave(new Promise<void>((_resolve, reject) => (fail = reject)));

      fail(new Error('offline'));
      await view.fixture.whenStable();

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Add room' })).toBeEnabled();
      consoleError.mockRestore();
    });
  });

  it('closes on Cancel', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New room' })).not.toBeInTheDocument(),
    );
  });
});
