import { TestBed } from '@angular/core/testing';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE_FUNCTIONS } from '../firebase/firebase.config';
import { RoomsWalkUpService } from './rooms-walk-up.service';

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
}));

const link = { officeId: 'hq', roomId: 'boardroom', token: 'd123' };

function setup(data: unknown) {
  TestBed.configureTestingModule({
    providers: [{ provide: FIREBASE_FUNCTIONS, useValue: { __fake: 'functions' } }],
  });
  const call = vi.fn().mockResolvedValue({ data });
  vi.mocked(httpsCallable).mockReturnValue(call as never);
  return { service: TestBed.inject(RoomsWalkUpService), call };
}

describe('RoomsWalkUpService', () => {
  it("fetches the room's status through the roomsWalkUp callable", async () => {
    const status = { status: 'free' };
    const { service, call } = setup(status);

    await expect(service.status(link)).resolves.toBe(status);

    expect(httpsCallable).toHaveBeenCalledWith({ __fake: 'functions' }, 'roomsWalkUp');
    expect(call).toHaveBeenCalledWith({ action: 'status', ...link });
  });

  it('books the room from now', async () => {
    const { service, call } = setup({ bookingId: 'b1' });
    await expect(service.book(link, 30, 'Sam')).resolves.toBe('b1');
    expect(call).toHaveBeenCalledWith({ action: 'book', ...link, minutes: 30, name: 'Sam' });
  });

  it('leaves the name out when there is none, as Firebase would send it as null', async () => {
    const { service, call } = setup({ bookingId: 'b1' });
    await service.book(link, 30);
    expect(call.mock.calls[0]?.[0]).toStrictEqual({ action: 'book', ...link, minutes: 30 });
  });

  it('checks in, extends and ends a booking', async () => {
    const { service, call } = setup({ bookingId: 'b1' });
    for (const action of ['checkIn', 'extend', 'end'] as const) {
      await service.change(link, action, 'b1');
      expect(call).toHaveBeenCalledWith({ action, ...link, bookingId: 'b1' });
    }
  });
});
