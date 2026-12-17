import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OrganizationFormDialog } from './organization-form-dialog';

async function open(initial?: { name: string; color: string }, inputs = {}) {
  const saveHandler = vi.fn().mockResolvedValue(undefined);
  const view = await render(OrganizationFormDialog, { inputs: { saveHandler, ...inputs } });
  view.fixture.componentInstance.open(initial);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, saveHandler };
}

describe('OrganizationFormDialog', () => {
  it('opens empty, in the default color, saying what an organization keeps apart', async () => {
    await open();

    expect(await screen.findByRole('heading', { name: 'New organization' })).toBeInTheDocument();
    expect(screen.getByText(/kept apart from your other organizations/i)).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(screen.getByRole('radio', { name: 'Indigo' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
  });

  it('makes an organization with the trimmed name and the color picked', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText('Name'), '  Acme Robotics  ');
    await user.click(screen.getByRole('radio', { name: 'Red' }));
    expect(screen.getByRole('radio', { name: 'Red' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: 'Indigo' })).toHaveAttribute('aria-checked', 'false');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(saveHandler).toHaveBeenCalledWith({ name: 'Acme Robotics', color: '#ef4444' });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New organization' })).not.toBeInTheDocument(),
    );
  });

  it('saves on Enter, and opens prefilled for a rename', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open(
      { name: 'Acme', color: '#22c55e' },
      { heading: 'Rename organization', submitLabel: 'Save', description: null },
    );

    expect(await screen.findByRole('heading', { name: 'Rename organization' })).toBeInTheDocument();
    expect(screen.queryByText(/kept apart/i)).not.toBeInTheDocument();
    const name = screen.getByLabelText('Name');
    expect(name).toHaveValue('Acme');
    expect(screen.getByRole('radio', { name: 'Green' })).toHaveAttribute('aria-checked', 'true');

    await user.type(name, ' Inc{Enter}');
    expect(saveHandler).toHaveBeenCalledWith({ name: 'Acme Inc', color: '#22c55e' });
  });

  it('refuses a name of nothing but spaces', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText('Name'), '   {Enter}');

    expect(saveHandler).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('A name is required.');
  });

  it('stays open and says so when saving fails', async () => {
    const user = userEvent.setup();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { saveHandler } = await open();
    saveHandler.mockRejectedValueOnce(new Error('permission-denied'));

    await user.type(await screen.findByLabelText('Name'), 'Acme');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('heading', { name: 'New organization' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('closes on Cancel, and on Escape in the name', async () => {
    const user = userEvent.setup();
    const { fixture } = await open();

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New organization' })).not.toBeInTheDocument(),
    );

    fixture.componentInstance.open();
    fixture.detectChanges();
    await user.type(await screen.findByLabelText('Name'), '{Escape}');
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New organization' })).not.toBeInTheDocument(),
    );
  });
});
