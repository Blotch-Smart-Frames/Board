import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { RoomFormDialog } from './room-form-dialog';
import {
  DEFAULT_ROOM_CHECK_IN,
  DEFAULT_ROOM_WALK_UP,
  type CreateRoomInput,
  type OfficeFacilities,
  type RoomSettingsInput,
} from '../../../shared/types/board';

/** New rooms' door settings. */
const DOOR = {
  privacy: 'organizer',
  checkIn: DEFAULT_ROOM_CHECK_IN,
  walkUp: DEFAULT_ROOM_WALK_UP,
} as const;

type RoomDetails = Omit<CreateRoomInput, 'customFacilities'> & {
  customFacilities?: string[];
};

const room = (details: RoomDetails): RoomSettingsInput => ({
  customFacilities: [],
  ...details,
  ...DOOR,
});

async function open(
  initial?: RoomSettingsInput,
  saveHandler = vi.fn().mockResolvedValue(undefined),
  facilities?: OfficeFacilities,
) {
  const view = await render(RoomFormDialog, {
    inputs: {
      heading: 'New room',
      submitLabel: 'Add room',
      saveHandler,
      ...(facilities && { facilities }),
    },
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
    await open(room({ name: 'Boardroom', capacity: 12, floor: null, amenities: ['whiteboard'] }));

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
      customFacilities: [],
      ...DOOR,
    });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New room' })).not.toBeInTheDocument(),
    );
  });

  it('clears equipment and saves a blank location as none', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open(
      room({ name: 'Boardroom', capacity: 12, floor: '  ', amenities: ['display', 'phone'] }),
    );

    await user.click(await screen.findByRole('checkbox', { name: 'Display' }));
    await user.type(screen.getByLabelText('Name'), '{Enter}');

    expect(saveHandler).toHaveBeenCalledWith({
      name: 'Boardroom',
      capacity: 12,
      floor: null,
      amenities: ['phone'],
      customFacilities: [],
      ...DOOR,
    });
  });

  it("offers the office's own facilities after the built-in ones, and saves them", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open(
      room({ name: 'Huddle', capacity: 4, floor: null, amenities: [], customFacilities: ['f-tv'] }),
      undefined,
      { 'f-zoom': 'Zoom Room', 'f-tv': 'Big TV' },
    );

    const labels = screen
      .getAllByRole('checkbox')
      .map((box) => box.closest('label')?.textContent?.trim());
    expect(labels.slice(0, 9)).toContain('Projector');
    expect(labels.slice(9, 11)).toEqual(['Big TV', 'Zoom Room']);
    expect(screen.getByText("This office's own")).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Big TV' })).toBeChecked();
    expect(screen.queryByText(/from its Facilities/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: 'Zoom Room' }));
    await user.click(screen.getByRole('checkbox', { name: 'Big TV' }));
    await user.click(screen.getByRole('checkbox', { name: 'Air conditioning' }));
    await user.click(screen.getByRole('button', { name: 'Add room' }));

    expect(saveHandler).toHaveBeenCalledWith(
      expect.objectContaining({ amenities: ['air-conditioning'], customFacilities: ['f-zoom'] }),
    );
  });

  it('points to the Facilities list when the office has none of its own', async () => {
    await open();
    expect(await screen.findByText(/from its Facilities/)).toBeInTheDocument();
  });

  it('drops facilities the office has removed when saving', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open(
      room({
        name: 'Huddle',
        capacity: 4,
        floor: null,
        amenities: [],
        customFacilities: ['f-gone', 'f-tv'],
      }),
      undefined,
      { 'f-tv': 'Big TV' },
    );

    await user.click(screen.getByRole('button', { name: 'Add room' }));

    expect(saveHandler).toHaveBeenCalledWith(
      expect.objectContaining({ customFacilities: ['f-tv'] }),
    );
  });

  it("stops at the rules' limit of the office's own facilities per room", async () => {
    const user = userEvent.setup();
    const facilities = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`f-${i}`, `Thing ${String(i).padStart(2, '0')}`]),
    );
    await open(
      room({
        name: 'Huddle',
        capacity: 4,
        floor: null,
        amenities: [],
        customFacilities: Object.keys(facilities).slice(0, 20),
      }),
      undefined,
      facilities,
    );

    expect(screen.getByRole('checkbox', { name: 'Thing 20' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: 'Display' })).toBeEnabled();
    await user.click(screen.getByRole('checkbox', { name: 'Thing 00' }));
    expect(screen.getByRole('checkbox', { name: 'Thing 20' })).toBeEnabled();
  });

  it('counts only facilities the office still has toward the limit', async () => {
    const facilities = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [`f-${i}`, `Thing ${String(i).padStart(2, '0')}`]),
    );
    const { fixture } = await open(
      room({
        name: 'Huddle',
        capacity: 4,
        floor: null,
        amenities: [],
        customFacilities: Object.keys(facilities).slice(0, 20),
      }),
      undefined,
      facilities,
    );
    expect(screen.getByRole('checkbox', { name: 'Thing 20' })).toBeDisabled();

    // Another manager removes one of the room's facilities while the form is open.
    const { ['f-0']: _removed, ...rest } = facilities;
    fixture.componentRef.setInput('facilities', rest);
    fixture.detectChanges();

    expect(screen.getByRole('checkbox', { name: 'Thing 20' })).toBeEnabled();
  });

  it('needs a name and a sensible number of seats', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open(
      room({ name: 'Boardroom', capacity: 12, floor: null, amenities: [] }),
    );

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
      room({ name: 'Boardroom', capacity: 12, floor: null, amenities: [] }),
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
        room({ name: 'Boardroom', capacity: 8, floor: null, amenities: [] }),
        vi.fn().mockReturnValueOnce(finish),
      );
      await user.click(await screen.findByRole('button', { name: 'Add room' }));
      view.fixture.componentInstance.close();
      view.fixture.componentInstance.open(
        room({ name: 'Focus', capacity: 2, floor: null, amenities: [] }),
      );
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

  describe('door settings', () => {
    it('start with the defaults: who booked it, no check-in, members book at the door', async () => {
      await open();

      expect(await screen.findByRole('radio', { name: 'Who booked it' })).toBeChecked();
      expect(
        screen.getByRole('checkbox', { name: 'Give the room back if nobody checks in' }),
      ).not.toBeChecked();
      expect(screen.queryByLabelText('Release after (minutes)')).not.toBeInTheDocument();
      expect(
        screen.getByRole('checkbox', { name: "Let people book from the room's QR code" }),
      ).toBeChecked();
      expect(
        screen.getByRole('checkbox', { name: 'Without signing in to Board' }),
      ).not.toBeChecked();
      expect(screen.getByLabelText('Longest booking')).toHaveTextContent('60 minutes');
    });

    it("prefill an existing room's", async () => {
      await open({
        ...room({ name: 'Boardroom', capacity: 8, floor: null, amenities: [] }),
        privacy: 'busy',
        checkIn: { required: true, releaseAfterMinutes: 15, opensMinutesBefore: 0 },
        walkUp: { enabled: true, anonymous: true, maxMinutes: 30 },
      });

      expect(
        await screen.findByRole('radio', { name: 'Only that the room is busy' }),
      ).toBeChecked();
      expect(screen.getByLabelText('Release after (minutes)')).toHaveValue(15);
      expect(screen.getByLabelText('Opens before (minutes)')).toHaveValue(0);
      expect(screen.getByRole('checkbox', { name: 'Without signing in to Board' })).toBeChecked();
      expect(screen.getByLabelText('Longest booking')).toHaveTextContent('30 minutes');
    });

    it('save what the admin chose', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await open(
        room({ name: 'Boardroom', capacity: 8, floor: null, amenities: [] }),
      );

      await user.click(
        await screen.findByRole('radio', { name: 'Meeting title and who booked it' }),
      );
      await user.click(
        screen.getByRole('checkbox', { name: 'Give the room back if nobody checks in' }),
      );
      const release = screen.getByLabelText('Release after (minutes)');
      await user.clear(release);
      await user.type(release, '15');
      await user.click(screen.getByRole('checkbox', { name: 'Without signing in to Board' }));
      await user.click(screen.getByLabelText('Longest booking'));
      await user.click(await screen.findByRole('option', { name: '30 minutes' }));
      await user.click(screen.getByRole('button', { name: 'Add room' }));

      expect(saveHandler).toHaveBeenCalledWith(
        expect.objectContaining({
          privacy: 'full',
          checkIn: { required: true, releaseAfterMinutes: 15, opensMinutesBefore: 5 },
          walkUp: { enabled: true, anonymous: true, maxMinutes: 30 },
        }),
      );
    });

    it('hide the door booking options once booking at the door is off', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await open(
        room({ name: 'Boardroom', capacity: 8, floor: null, amenities: [] }),
      );

      await user.click(
        await screen.findByRole('checkbox', { name: "Let people book from the room's QR code" }),
      );

      expect(screen.queryByLabelText('Longest booking')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Add room' }));
      expect(saveHandler).toHaveBeenCalledWith(
        expect.objectContaining({ walkUp: { ...DEFAULT_ROOM_WALK_UP, enabled: false } }),
      );
    });

    it('check the check-in minutes while check-in is on', async () => {
      const user = userEvent.setup();
      await open(room({ name: 'Boardroom', capacity: 8, floor: null, amenities: [] }));
      await user.click(
        await screen.findByRole('checkbox', { name: 'Give the room back if nobody checks in' }),
      );
      const release = screen.getByLabelText('Release after (minutes)');
      const opens = screen.getByLabelText('Opens before (minutes)');
      const save = screen.getByRole('button', { name: 'Add room' });

      await user.clear(release);
      await user.type(release, '0');
      expect(await screen.findByText('Release after at least 1 minute')).toBeInTheDocument();
      expect(save).toBeDisabled();
      await user.clear(release);
      await user.type(release, '61');
      expect(await screen.findByText('Release after at most 60 minutes')).toBeInTheDocument();
      await user.clear(release);
      expect(await screen.findByText('Enter when to give the room back')).toBeInTheDocument();
      await user.type(release, '10');

      await user.clear(opens);
      await user.type(opens, '-1');
      expect(await screen.findByText("Check-in can't open after the start")).toBeInTheDocument();
      await user.clear(opens);
      await user.type(opens, '61');
      expect(
        await screen.findByText('Check-in opens at most 60 minutes before'),
      ).toBeInTheDocument();
      await user.clear(opens);
      expect(await screen.findByText('Enter when check-in opens')).toBeInTheDocument();
      expect(save).toBeDisabled();
    });

    it('save the default check-in minutes in place of bad ones once check-in is off', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await open(
        room({ name: 'Boardroom', capacity: 8, floor: null, amenities: [] }),
      );
      const checkIn = await screen.findByRole('checkbox', {
        name: 'Give the room back if nobody checks in',
      });
      await user.click(checkIn);
      await user.clear(screen.getByLabelText('Release after (minutes)'));
      const opens = screen.getByLabelText('Opens before (minutes)');
      await user.clear(opens);
      await user.type(opens, '61');
      await user.click(checkIn);

      await user.click(screen.getByRole('button', { name: 'Add room' }));

      expect(saveHandler).toHaveBeenCalledWith(
        expect.objectContaining({ checkIn: DEFAULT_ROOM_CHECK_IN }),
      );
    });

    it('save the default check-in minutes in place of empty ones once check-in is off', async () => {
      const user = userEvent.setup();
      const { saveHandler } = await open(
        room({ name: 'Boardroom', capacity: 8, floor: null, amenities: [] }),
      );
      const checkIn = await screen.findByRole('checkbox', {
        name: 'Give the room back if nobody checks in',
      });
      await user.click(checkIn);
      await user.clear(screen.getByLabelText('Release after (minutes)'));
      await user.clear(screen.getByLabelText('Opens before (minutes)'));
      await user.click(checkIn);

      await user.click(screen.getByRole('button', { name: 'Add room' }));

      expect(saveHandler).toHaveBeenCalledWith(
        expect.objectContaining({ checkIn: DEFAULT_ROOM_CHECK_IN }),
      );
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
