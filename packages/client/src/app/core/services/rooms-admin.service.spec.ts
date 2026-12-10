import { TestBed } from '@angular/core/testing';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE_FUNCTIONS } from '../firebase/firebase.config';
import { RoomsAdminService } from './rooms-admin.service';

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
}));

const room = { officeId: 'hq', roomId: 'boardroom' };

function setup(data: unknown) {
  TestBed.configureTestingModule({
    providers: [{ provide: FIREBASE_FUNCTIONS, useValue: { __fake: 'functions' } }],
  });
  const call = vi.fn().mockResolvedValue({ data });
  vi.mocked(httpsCallable).mockReturnValue(call as never);
  return { service: TestBed.inject(RoomsAdminService), call };
}

describe('RoomsAdminService', () => {
  it('creates a display key through the roomsAdmin callable', async () => {
    const { service, call } = setup({ keyId: 'k1', key: 'bdk_secret' });

    await expect(service.createDisplayKey(room, 'Door')).resolves.toEqual({
      keyId: 'k1',
      key: 'bdk_secret',
    });

    expect(httpsCallable).toHaveBeenCalledWith({ __fake: 'functions' }, 'roomsAdmin');
    expect(call).toHaveBeenCalledWith({ action: 'createDisplayKey', ...room, label: 'Door' });
  });

  it('revokes a display key', async () => {
    const { service, call } = setup({});
    await service.revokeDisplayKey(room, 'k1');
    expect(call).toHaveBeenCalledWith({ action: 'revokeDisplayKey', ...room, keyId: 'k1' });
  });

  it('gets and replaces the door link', async () => {
    const { service, call } = setup({ url: 'https://board.test/r/hq/boardroom?t=p1' });

    await expect(service.getDoorLink(room)).resolves.toBe('https://board.test/r/hq/boardroom?t=p1');
    await expect(service.rotateDoorLinks(room)).resolves.toBe(
      'https://board.test/r/hq/boardroom?t=p1',
    );

    expect(call).toHaveBeenCalledWith({ action: 'getDoorLink', ...room });
    expect(call).toHaveBeenCalledWith({ action: 'rotateDoorLinks', ...room });
  });
});
