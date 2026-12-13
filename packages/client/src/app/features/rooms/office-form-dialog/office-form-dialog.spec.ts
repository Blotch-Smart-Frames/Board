import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { OfficeFormDialog } from './office-form-dialog';
import type { CreateOfficeInput } from '../../../shared/types/board';

async function open(
  initial?: CreateOfficeInput,
  saveHandler = vi.fn().mockResolvedValue(undefined),
) {
  const view = await render(OfficeFormDialog, {
    inputs: { heading: 'New office', submitLabel: 'Create', saveHandler },
  });
  view.fixture.componentInstance.open(initial);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, saveHandler };
}

describe('OfficeFormDialog', () => {
  it("starts empty, in the browser's time zone", async () => {
    await open();

    expect(await screen.findByRole('heading', { name: 'New office' })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('');
    expect(screen.getByLabelText('Time zone')).toHaveTextContent(
      Intl.DateTimeFormat().resolvedOptions().timeZone,
    );
  });

  it('prefills an existing office', async () => {
    await open({ name: 'HQ', timeZone: 'Asia/Tokyo' });

    expect(await screen.findByLabelText('Name')).toHaveValue('HQ');
    expect(screen.getByLabelText('Time zone')).toHaveTextContent('Asia/Tokyo');
  });

  // Opening the time zone list renders every zone, about 400 options: 4 to 6
  // seconds when the whole suite runs at once, around the default 5 s limit.
  it('saves the trimmed name and chosen time zone, then closes', { timeout: 15_000 }, async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText('Name'), '  London office  ');
    await user.click(screen.getByLabelText('Time zone'));
    await user.click(await screen.findByRole('option', { name: 'Europe/London' }));
    expect(screen.getByLabelText('Time zone')).toHaveTextContent('Europe/London');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    expect(saveHandler).toHaveBeenCalledWith({ name: 'London office', timeZone: 'Europe/London' });
    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New office' })).not.toBeInTheDocument(),
    );
  });

  it('saves when the form is submitted with Enter', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText('Name'), 'HQ{Enter}');

    expect(saveHandler).toHaveBeenCalledWith(expect.objectContaining({ name: 'HQ' }));
  });

  it('needs a name', async () => {
    const { saveHandler } = await open();

    expect(await screen.findByRole('button', { name: 'Create' })).toBeDisabled();
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('keeps the name within what can be saved', async () => {
    await open();

    expect(await screen.findByLabelText('Name')).toHaveAttribute('maxlength', '80');
  });

  it("doesn't take a name of only spaces", async () => {
    const user = userEvent.setup();
    const { saveHandler } = await open();

    await user.type(await screen.findByLabelText('Name'), '   ');
    await user.tab();

    expect(await screen.findByText('A name is required')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create' })).toBeDisabled();
    await user.type(screen.getByLabelText('Name'), '{Enter}');
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('stays open with an error when saving fails', async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await open({ name: 'HQ', timeZone: 'UTC' }, vi.fn().mockRejectedValue(new Error('offline')));

    await user.click(await screen.findByRole('button', { name: 'Create' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
    expect(screen.getByRole('heading', { name: 'New office' })).toBeInTheDocument();
    consoleError.mockRestore();
  });

  describe('when reopened while a save is still running', () => {
    async function reopenDuringSave(finish: Promise<void>) {
      const user = userEvent.setup();
      const view = await open({ name: 'HQ', timeZone: 'UTC' }, vi.fn().mockReturnValueOnce(finish));
      await user.click(await screen.findByRole('button', { name: 'Create' }));
      view.fixture.componentInstance.close();
      view.fixture.componentInstance.open({ name: 'Studio', timeZone: 'UTC' });
      view.fixture.detectChanges();
      await view.fixture.whenStable();
      return view;
    }

    it('keeps the new draft open when the earlier save finishes', async () => {
      let finish!: () => void;
      const view = await reopenDuringSave(new Promise<void>((resolve) => (finish = resolve)));

      finish();
      await view.fixture.whenStable();

      expect(screen.getByRole('heading', { name: 'New office' })).toBeInTheDocument();
      expect(screen.getByLabelText('Name')).toHaveValue('Studio');
      expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
    });

    it("doesn't show the earlier save's error in the new draft", async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      let fail!: (error: Error) => void;
      const view = await reopenDuringSave(new Promise<void>((_resolve, reject) => (fail = reject)));

      fail(new Error('offline'));
      await view.fixture.whenStable();

      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Create' })).toBeEnabled();
      consoleError.mockRestore();
    });
  });

  it('closes on Cancel', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'New office' })).not.toBeInTheDocument(),
    );
  });
});
