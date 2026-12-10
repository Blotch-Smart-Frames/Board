import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OfficeFacilitiesDialog } from './office-facilities-dialog';
import type { OfficeFacilities, OfficeFacilityChanges } from '../../../shared/types/board';

async function open(
  facilities: OfficeFacilities = {},
  saveHandler = vi.fn().mockResolvedValue(undefined),
) {
  const view = await render(OfficeFacilitiesDialog, { inputs: { facilities, saveHandler } });
  view.fixture.componentInstance.open();
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  await screen.findByRole('heading', { name: 'Facilities' });
  return { ...view, saveHandler };
}

const save = (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole('button', { name: 'Save' }));

describe('OfficeFacilitiesDialog', () => {
  it('lists the built-in facilities, and says when the office has none of its own', async () => {
    await open();

    expect(screen.getByText('Projector')).toBeInTheDocument();
    expect(screen.getByText('Air conditioning')).toBeInTheDocument();
    expect(screen.getByText('None yet.')).toBeInTheDocument();
  });

  it("adds facilities, by button or Enter, and saves them with the office's own ids", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({ 'f-tv': 'Big TV' });

    const field = screen.getByLabelText('New facility');
    await user.type(field, '  Zoom Room  ');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(field).toHaveValue('');
    await user.type(field, 'Coffee machine{Enter}');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    await save(user);

    expect(saveHandler).toHaveBeenCalledTimes(1);
    const { set, removed } = saveHandler.mock.calls[0]![0] as OfficeFacilityChanges;
    expect(Object.values(set).sort()).toEqual(['Coffee machine', 'Zoom Room']);
    expect(Object.keys(set).every((id) => /^f-[0-9a-f]{8}$/.test(id))).toBe(true);
    expect(removed).toEqual([]);
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Facilities' })).not.toBeInTheDocument(),
    );
  });

  it("refuses a name that's already taken, built in or not", async () => {
    const user = userEvent.setup();
    await open({ 'f-tv': 'Big TV' });

    await user.type(screen.getByLabelText('New facility'), 'projector{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "There's already a facility called Projector.",
    );
    await user.clear(screen.getByLabelText('New facility'));
    await user.type(screen.getByLabelText('New facility'), 'BIG TV{Enter}');
    expect(screen.getByRole('alert')).toHaveTextContent(
      "There's already a facility called Big TV.",
    );

    await user.clear(screen.getByLabelText('New facility'));
    await user.type(screen.getByLabelText('New facility'), 'Zoom Room{Enter}');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('renames and removes facilities, warning that rooms lose removed ones', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({ 'f-tv': 'Big TV', 'f-zoom': 'Zoom Room' });

    expect(screen.queryByText(/takes it off every room/)).not.toBeInTheDocument();
    const name = screen.getByLabelText('Name for Big TV');
    await user.clear(name);
    await user.type(name, 'Large TV');
    await user.click(screen.getByRole('button', { name: 'Remove Zoom Room' }));
    expect(screen.getByText(/takes it off every room/)).toBeInTheDocument();
    await save(user);

    expect(saveHandler).toHaveBeenCalledWith({ set: { 'f-tv': 'Large TV' }, removed: ['f-zoom'] });
  });

  it('saves only what changed since it opened, so a facility added meanwhile stays', async () => {
    const user = userEvent.setup();
    const { saveHandler, fixture } = await open({ 'f-tv': 'Big TV', 'f-zoom': 'Zoom Room' });

    // Another manager adds a facility while this dialog is open.
    fixture.componentRef.setInput('facilities', {
      'f-tv': 'Big TV',
      'f-zoom': 'Zoom Room',
      'f-new': 'Coffee machine',
    });
    fixture.detectChanges();
    expect(screen.queryByText(/takes it off every room/)).not.toBeInTheDocument();
    const name = screen.getByLabelText('Name for Big TV');
    await user.clear(name);
    await user.type(name, 'Large TV');
    await save(user);

    expect(saveHandler).toHaveBeenCalledWith({ set: { 'f-tv': 'Large TV' }, removed: [] });
  });

  it('needs every facility named, and no two named alike', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open({ 'f-tv': 'Big TV', 'f-zoom': 'Zoom Room' });

    const name = screen.getByLabelText('Name for Zoom Room');
    await user.clear(name);
    await user.type(name, '   ');
    await save(user);
    expect(screen.getByRole('alert')).toHaveTextContent('Give every facility a name.');

    await user.clear(name);
    await user.type(name, 'big tv ');
    await save(user);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "There's already a facility called Big TV.",
    );

    await user.clear(name);
    await user.type(name, 'Whiteboard');
    await save(user);
    expect(screen.getByRole('alert')).toHaveTextContent(
      "There's already a facility called Whiteboard.",
    );
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('ignores adding a blank name', async () => {
    const user = userEvent.setup();
    await open();

    await user.type(screen.getByLabelText('New facility'), '   {Enter}');

    expect(screen.getByText('None yet.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('stops adding at the limit', async () => {
    const facilities = Object.fromEntries(
      Array.from({ length: 30 }, (_, i) => [`f-${i}`, `Thing ${i}`]),
    );
    await open(facilities);

    expect(screen.queryByLabelText('New facility')).not.toBeInTheDocument();
    expect(screen.getByText('An office can have up to 30 of its own.')).toBeInTheDocument();
  });

  it('shows a spinner while saving, and an error if it fails', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    let fail!: (error: Error) => void;
    const saveHandler = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
    await open({}, saveHandler);

    await save(user);
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    fail(new Error('denied'));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Something went wrong. Please try again.',
    );
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    consoleError.mockRestore();
  });

  it('leaves a reopened dialog alone when an earlier save finishes', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pending: { resolve: () => void; reject: (error: Error) => void }[] = [];
    const saveHandler = vi.fn(
      () => new Promise<void>((resolve, reject) => pending.push({ resolve, reject })),
    );
    const { fixture } = await open({}, saveHandler);

    await save(user);
    fixture.componentInstance.close();
    fixture.componentInstance.open();
    await fixture.whenStable();
    await save(user);
    fixture.componentInstance.close();
    fixture.componentInstance.open();
    await fixture.whenStable();

    pending[0]!.resolve();
    pending[1]!.reject(new Error('denied'));
    await fixture.whenStable();

    expect(await screen.findByRole('heading', { name: 'Facilities' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    consoleError.mockRestore();
  });

  it('closes with Cancel', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Facilities' })).not.toBeInTheDocument(),
    );
  });
});
