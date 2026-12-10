import { fireEvent, render, screen, waitFor, within } from '@testing-library/angular';
import userEvent from '@testing-library/user-event';
import { RoomsAdminService } from '../../../core/services/rooms-admin.service';
import { MAX_DISPLAY_KEYS, type Room, type RoomDisplayKey } from '../../../shared/types/board';
import { RoomDoorDialog } from './room-door-dialog';

const key = (id: string, label: string, last4 = 'abcd') =>
  ({ id, label, last4, createdAt: null }) as unknown as RoomDisplayKey;

const room = (displayKeys: RoomDisplayKey[] = []) =>
  ({ id: 'boardroom', name: 'Board room', displayKeys }) as unknown as Room;

const DOOR_URL = 'https://board.test/r/hq/boardroom?t=p1';

function adminService() {
  return {
    createDisplayKey: vi.fn().mockResolvedValue({ keyId: 'k2', key: 'bdk_new-secret' }),
    revokeDisplayKey: vi.fn().mockResolvedValue(undefined),
    getDoorLink: vi.fn().mockResolvedValue(DOOR_URL),
    rotateDoorLinks: vi.fn().mockResolvedValue('https://board.test/r/hq/boardroom?t=p2'),
  };
}

async function open(keys: RoomDisplayKey[] = [], admin = adminService()) {
  const view = await render(RoomDoorDialog, {
    inputs: { officeId: 'hq', room: room(keys) },
    providers: [{ provide: RoomsAdminService, useValue: admin }],
  });
  view.fixture.componentInstance.open();
  view.fixture.detectChanges();
  await view.fixture.whenStable();
  await screen.findByRole('heading', { name: 'Door display' });
  return { ...view, admin };
}

/** Assistive tech's synthetic click (detail 0) confirms without a hold. */
const confirm = (button: HTMLElement) => fireEvent.click(button, { detail: 0 });

const ref = { officeId: 'hq', roomId: 'boardroom' };

describe('RoomDoorDialog', () => {
  describe('display keys', () => {
    it('lists the keys by label and their last four characters', async () => {
      await open([key('k1', 'Frame by the door', 'k9z2')]);

      const list = screen.getByRole('list', { name: 'Display keys' });
      expect(within(list).getByText('Frame by the door')).toBeInTheDocument();
      expect(within(list).getByText('bdk_…k9z2')).toBeInTheDocument();
    });

    it('creates a key and shows it once, ready to copy', async () => {
      const user = userEvent.setup();
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
      const { admin } = await open();

      await user.type(screen.getByLabelText('New key for'), '  Lobby frame  ');
      await user.click(screen.getByRole('button', { name: 'Create key' }));

      expect(admin.createDisplayKey).toHaveBeenCalledWith(ref, 'Lobby frame');
      expect(await screen.findByText(/Copy the key for Lobby frame now/)).toBeInTheDocument();
      expect(screen.getByLabelText('New display key')).toHaveValue('bdk_new-secret');
      expect(screen.getByLabelText('New key for')).toHaveValue('');

      await user.click(screen.getByRole('button', { name: 'Copy' }));
      expect(writeText).toHaveBeenCalledWith('bdk_new-secret');
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
    });

    it('needs a name for the key, and not just spaces', async () => {
      const user = userEvent.setup();
      const { admin } = await open();
      const create = screen.getByRole('button', { name: 'Create key' });

      expect(create).toBeDisabled();
      await user.type(screen.getByLabelText('New key for'), '   ');
      expect(create).toBeDisabled();
      expect(screen.getByLabelText('New key for')).toHaveAttribute('maxlength', '60');
      await user.type(screen.getByLabelText('New key for'), '{Enter}');
      expect(admin.createDisplayKey).not.toHaveBeenCalled();
    });

    it("explains when the room can't have another key", async () => {
      await open(Array.from({ length: MAX_DISPLAY_KEYS }, (_, i) => key(`k${i}`, `Frame ${i}`)));

      expect(screen.queryByLabelText('New key for')).not.toBeInTheDocument();
      expect(screen.getByText(/Revoke one to add another/)).toBeInTheDocument();
    });

    it('revokes a key, busy until done', async () => {
      let finish!: () => void;
      const admin = adminService();
      admin.revokeDisplayKey.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
      const view = await open([key('k1', 'Frame by the door')], admin);
      const revoke = screen.getByRole('button', {
        name: 'Hold to revoke the key for Frame by the door',
      });

      confirm(revoke);
      view.fixture.detectChanges();

      expect(admin.revokeDisplayKey).toHaveBeenCalledWith(ref, 'k1');
      expect(revoke).toBeDisabled();
      finish();
      await waitFor(() => expect(revoke).toBeEnabled());
    });

    it("shows the server's reason when a change fails", async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const admin = adminService();
      admin.createDisplayKey.mockRejectedValue({
        code: 'functions/failed-precondition',
        message: 'A room can have at most 10 display keys. Revoke one first.',
      });
      const user = userEvent.setup();
      await open([], admin);

      await user.type(screen.getByLabelText('New key for'), 'Lobby');
      await user.click(screen.getByRole('button', { name: 'Create key' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('at most 10 display keys');
      expect(screen.getByRole('button', { name: 'Create key' })).toBeEnabled();
      consoleError.mockRestore();
    });
  });

  describe('QR code', () => {
    it("shows the room's QR code, ready to download or open", async () => {
      const user = userEvent.setup();
      const { admin } = await open();

      await user.click(screen.getByRole('button', { name: 'Show QR code' }));

      expect(admin.getDoorLink).toHaveBeenCalledWith(ref);
      const image = await screen.findByRole('img', { name: 'QR code for Board room' });
      const [type, svg] = (image.getAttribute('src') as string).split(',');
      expect(type).toBe('data:image/svg+xml;charset=utf-8');
      expect(decodeURIComponent(svg as string)).toMatch(/^<svg /);
      const download = screen.getByRole('link', { name: 'Download' });
      expect(download).toHaveAttribute('download', 'Board-room-qr-code.svg');
      expect(download.getAttribute('href')).toBe(image.getAttribute('src'));
      expect(screen.getByRole('link', { name: 'Open the page' })).toHaveAttribute('href', DOOR_URL);
    });

    it('replaces the QR code, retiring the old one', async () => {
      const user = userEvent.setup();
      const { admin } = await open();
      await user.click(screen.getByRole('button', { name: 'Show QR code' }));
      const before = (await screen.findByRole('img')).getAttribute('src');

      confirm(screen.getByRole('button', { name: 'Hold to replace' }));

      expect(admin.rotateDoorLinks).toHaveBeenCalledWith(ref);
      await waitFor(() =>
        expect(screen.getByRole('link', { name: 'Open the page' })).toHaveAttribute(
          'href',
          'https://board.test/r/hq/boardroom?t=p2',
        ),
      );
      expect(screen.getByRole('img').getAttribute('src')).not.toBe(before);
      expect(screen.getByRole('button', { name: 'Hold to replace' })).toBeEnabled();
    });

    it('hides a QR code that was replaced elsewhere, as it no longer works', async () => {
      const user = userEvent.setup();
      const view = await open();
      await user.click(screen.getByRole('button', { name: 'Show QR code' }));
      expect(await screen.findByRole('img')).toBeInTheDocument();

      // Another admin replaced the room's QR code.
      view.fixture.componentRef.setInput('room', { ...room(), doorTokenVersion: 1 });
      await view.fixture.whenStable();

      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Show QR code' }));
      expect(await screen.findByRole('img')).toBeInTheDocument();
      expect(view.admin.getDoorLink).toHaveBeenCalledTimes(2);
    });

    it('keeps showing the QR code it replaced once the room catches up', async () => {
      const user = userEvent.setup();
      const view = await open();
      await user.click(screen.getByRole('button', { name: 'Show QR code' }));
      confirm(await screen.findByRole('button', { name: 'Hold to replace' }));
      await waitFor(() =>
        expect(screen.getByRole('link', { name: 'Open the page' })).toHaveAttribute(
          'href',
          'https://board.test/r/hq/boardroom?t=p2',
        ),
      );

      view.fixture.componentRef.setInput('room', { ...room(), doorTokenVersion: 1 });
      await view.fixture.whenStable();

      expect(screen.getByRole('link', { name: 'Open the page' })).toHaveAttribute(
        'href',
        'https://board.test/r/hq/boardroom?t=p2',
      );
    });

    it("lets you try again when the link can't be loaded", async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const user = userEvent.setup();
      const admin = adminService();
      admin.getDoorLink.mockRejectedValueOnce(new Error('offline'));
      await open([], admin);

      await user.click(screen.getByRole('button', { name: 'Show QR code' }));

      expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong');
      await user.click(screen.getByRole('button', { name: 'Show QR code' }));
      expect(await screen.findByRole('img')).toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      consoleError.mockRestore();
    });
  });

  describe('when reopened while a call is still running', () => {
    /** Reopens the dialog, as for another room, and waits for it to settle. */
    async function reopen(view: Awaited<ReturnType<typeof open>>) {
      view.fixture.componentInstance.open();
      view.fixture.detectChanges();
      await view.fixture.whenStable();
    }

    it("drops the earlier opening's new key, QR code and errors", async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
      const user = userEvent.setup();
      let resolveKey!: (value: { keyId: string; key: string }) => void;
      let resolveLink!: (url: string) => void;
      let failRevoke!: (error: Error) => void;
      const admin = adminService();
      admin.createDisplayKey.mockReturnValue(new Promise((resolve) => (resolveKey = resolve)));
      admin.getDoorLink.mockReturnValue(new Promise((resolve) => (resolveLink = resolve)));
      admin.revokeDisplayKey.mockReturnValue(
        new Promise((_resolve, reject) => (failRevoke = reject)),
      );
      const view = await open([key('k1', 'Frame')], admin);
      await user.click(screen.getByRole('button', { name: 'Show QR code' }));
      confirm(screen.getByRole('button', { name: 'Hold to revoke the key for Frame' }));
      await user.type(screen.getByLabelText('New key for'), 'Lobby');
      await user.click(screen.getByRole('button', { name: 'Create key' }));

      await reopen(view);
      resolveKey({ keyId: 'k2', key: 'bdk_late' });
      resolveLink(DOOR_URL);
      failRevoke(new Error('offline'));
      await view.fixture.whenStable();

      expect(screen.queryByLabelText('New display key')).not.toBeInTheDocument();
      expect(screen.queryByRole('img')).not.toBeInTheDocument();
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Show QR code' })).toBeEnabled();
      expect(
        screen.getByRole('button', { name: 'Hold to revoke the key for Frame' }),
      ).toBeEnabled();
      consoleError.mockRestore();
    });

    it('holds Create key until the earlier key is made, then creates the new one', async () => {
      const user = userEvent.setup();
      let resolveKey!: (value: { keyId: string; key: string }) => void;
      const admin = adminService();
      admin.createDisplayKey.mockReturnValueOnce(new Promise((resolve) => (resolveKey = resolve)));
      const view = await open([], admin);
      await user.type(screen.getByLabelText('New key for'), 'Lobby');
      await user.click(screen.getByRole('button', { name: 'Create key' }));

      await reopen(view);
      await user.type(screen.getByLabelText('New key for'), 'Kitchen');
      // A second key can't be made while the first is still being made.
      expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();

      resolveKey({ keyId: 'k2', key: 'bdk_late' });
      await view.fixture.whenStable();
      await user.click(await screen.findByRole('button', { name: 'Create key' }));

      expect(admin.createDisplayKey).toHaveBeenLastCalledWith(ref, 'Kitchen');
      expect(await screen.findByText(/Copy the key for Kitchen now/)).toBeInTheDocument();
    });

    it("drops the earlier opening's replaced QR code", async () => {
      const user = userEvent.setup();
      let resolveRotate!: (url: string) => void;
      const admin = adminService();
      admin.rotateDoorLinks.mockReturnValue(new Promise((resolve) => (resolveRotate = resolve)));
      const view = await open([], admin);
      await user.click(screen.getByRole('button', { name: 'Show QR code' }));
      confirm(await screen.findByRole('button', { name: 'Hold to replace' }));

      await reopen(view);
      resolveRotate('https://board.test/r/hq/boardroom?t=late');
      await view.fixture.whenStable();

      expect(screen.queryByRole('img')).not.toBeInTheDocument();
    });
  });

  it('closes on Done', async () => {
    const user = userEvent.setup();
    await open();

    await user.click(screen.getByRole('button', { name: 'Done' }));

    await waitFor(() =>
      expect(screen.queryByRole('heading', { name: 'Door display' })).not.toBeInTheDocument(),
    );
  });

  it('names the download after a room without a name', async () => {
    const user = userEvent.setup();
    const view = await render(RoomDoorDialog, {
      inputs: { officeId: 'hq', room: undefined },
      providers: [{ provide: RoomsAdminService, useValue: adminService() }],
    });
    view.fixture.componentInstance.open();
    view.fixture.detectChanges();
    view.fixture.componentRef.setInput('room', room());
    await user.click(await screen.findByRole('button', { name: 'Show QR code' }));
    view.fixture.componentRef.setInput('room', undefined);
    view.fixture.detectChanges();

    expect(await screen.findByRole('link', { name: 'Download' })).toHaveAttribute(
      'download',
      'room-qr-code.svg',
    );
  });
});
