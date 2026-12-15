import type { Timestamp } from 'firebase/firestore';
import { render, screen, waitFor } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { LabelEditor } from './label-editor';
import { labelColors } from '../../../core/config/default-labels';
import type { Label } from '../../../shared/types/board';

// jsdom lacks these; the popover overlay used by the emoji picker touches them
// during positioning and teardown.
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollIntoView ??= function scrollIntoViewPolyfill(): void {};

function fakeLabel(overrides: Partial<Label> = {}): Label {
  return {
    id: 'l1',
    name: 'Urgent',
    color: labelColors[0],
    order: 'a0',
    createdAt: {} as Timestamp,
    updatedAt: {} as Timestamp,
    ...overrides,
  };
}

async function openWith(label: Label | null, saveHandler = vi.fn().mockResolvedValue(undefined)) {
  const view = await render(LabelEditor, { inputs: { saveHandler } });
  view.fixture.componentInstance.open(label);
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  return { ...view, saveHandler };
}

describe('LabelEditor', () => {
  it('opens in create mode with an empty name field', async () => {
    await openWith(null);

    expect(await screen.findByRole('heading', { name: /create label/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('');
  });

  it('opens in edit mode prefilled from the label', async () => {
    await openWith(fakeLabel({ name: 'Bug', emoji: '🐛' }));

    expect(await screen.findByRole('heading', { name: /edit label/i })).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Bug');
    expect(screen.getByRole('button', { name: /change emoji/i })).toHaveTextContent('🐛');
  });

  it('saves a trimmed name with no emoji when created', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await openWith(null);

    await user.type(await screen.findByLabelText('Name'), '  Bug  ');
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() =>
      expect(saveHandler).toHaveBeenCalledWith({
        name: 'Bug',
        color: labelColors[0],
        emoji: null,
      }),
    );
  });

  it('saves a null emoji when a label with none is renamed', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await openWith(fakeLabel({ name: 'Plain', emoji: null }));

    const name = await screen.findByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Plainer');
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() =>
      expect(saveHandler).toHaveBeenCalledWith({
        name: 'Plainer',
        color: labelColors[0],
        emoji: null,
      }),
    );
  });

  it('saves a null emoji when the emoji is removed from a label', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await openWith(fakeLabel({ name: 'Bug', emoji: '🐛' }));

    await user.click(await screen.findByRole('button', { name: /change emoji/i }));
    await user.click(await screen.findByRole('button', { name: /remove emoji/i }));
    await user.click(screen.getByRole('button', { name: /^save$/i }));

    await waitFor(() =>
      expect(saveHandler).toHaveBeenCalledWith({ name: 'Bug', color: labelColors[0], emoji: null }),
    );
  });

  it('blocks saving when the name is empty', async () => {
    const { saveHandler } = await openWith(null);

    expect(await screen.findByRole('button', { name: /^create$/i })).toBeDisabled();
    expect(saveHandler).not.toHaveBeenCalled();
  });

  it('saves the emoji picked from the emoji picker', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await openWith(null);

    await user.type(await screen.findByLabelText('Name'), 'Bug');
    await user.click(screen.getByRole('button', { name: /pick an emoji/i }));
    await user.click(await screen.findByRole('option', { name: /^bug$/i }));
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() =>
      expect(saveHandler).toHaveBeenCalledWith({ name: 'Bug', color: labelColors[0], emoji: '🐛' }),
    );
  });

  it('saves the picked color when a swatch is clicked', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await openWith(null);

    await user.type(await screen.findByLabelText('Name'), 'Bug');
    await user.click(screen.getByRole('radio', { name: labelColors[3] }));
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    await waitFor(() =>
      expect(saveHandler).toHaveBeenCalledWith({
        name: 'Bug',
        color: labelColors[3],
        emoji: null,
      }),
    );
  });

  it('closes when the Cancel button is clicked', async () => {
    const user = userEvent.setup();
    await openWith(null);

    await user.click(await screen.findByRole('button', { name: /cancel/i }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: /create label/i })).not.toBeInTheDocument(),
    );
  });

  it('closes when Escape is pressed in the form', async () => {
    const user = userEvent.setup();
    await openWith(null);

    const input = await screen.findByLabelText('Name');
    input.focus();
    await user.keyboard('{Escape}');

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: /create label/i })).not.toBeInTheDocument(),
    );
  });

  it('submits the form via Enter when the name is valid', async () => {
    const user = userEvent.setup();
    const { saveHandler } = await openWith(null);

    await user.type(await screen.findByLabelText('Name'), 'Bug{Enter}');

    await waitFor(() =>
      expect(saveHandler).toHaveBeenCalledWith({
        name: 'Bug',
        color: labelColors[0],
        emoji: null,
      }),
    );
  });

  it('surfaces a generic error when saving fails and keeps the dialog open', async () => {
    const user = userEvent.setup();
    const saveHandler = vi.fn().mockRejectedValue(new Error('offline'));
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    await openWith(null, saveHandler);

    await user.type(await screen.findByLabelText('Name'), 'Bug');
    await user.click(screen.getByRole('button', { name: /^create$/i }));

    expect(await screen.findByText(/something went wrong/i)).toBeInTheDocument();
    consoleError.mockRestore();
  });
});
