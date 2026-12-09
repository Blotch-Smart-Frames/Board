import { TestBed } from '@angular/core/testing';
import { httpsCallable } from 'firebase/functions';
import { FIREBASE_FUNCTIONS } from '../firebase/firebase.config';
import { RoomsBookingService, bookingErrorMessage } from './rooms-booking.service';

vi.mock('firebase/functions', () => ({
  httpsCallable: vi.fn(),
}));

describe('RoomsBookingService', () => {
  it('sends the request to the roomsBooking callable and returns the booking id', async () => {
    TestBed.configureTestingModule({
      providers: [{ provide: FIREBASE_FUNCTIONS, useValue: { __fake: 'functions' } }],
    });
    const call = vi.fn().mockResolvedValue({ data: { bookingId: 'b1' } });
    vi.mocked(httpsCallable).mockReturnValue(call as never);

    const request = { action: 'cancel', officeId: 'hq', bookingId: 'b1' } as const;
    await expect(TestBed.inject(RoomsBookingService).send(request)).resolves.toBe('b1');

    expect(httpsCallable).toHaveBeenCalledWith({ __fake: 'functions' }, 'roomsBooking');
    expect(call).toHaveBeenCalledWith(request);
  });
});

describe('bookingErrorMessage', () => {
  it("passes on the server's message for refusals people can act on", () => {
    expect(
      bookingErrorMessage({ code: 'functions/failed-precondition', message: 'Already booked.' }),
    ).toBe('Already booked.');
    expect(bookingErrorMessage({ code: 'functions/not-found', message: 'Room not found.' })).toBe(
      'Room not found.',
    );
    expect(
      bookingErrorMessage({ code: 'functions/resource-exhausted', message: 'Too many requests.' }),
    ).toBe('Too many requests.');
  });

  it('falls back to a generic message for anything else', () => {
    const generic = 'Something went wrong. Please try again.';
    expect(bookingErrorMessage({ code: 'functions/internal', message: 'INTERNAL' })).toBe(generic);
    expect(bookingErrorMessage({ code: 'functions/not-found' })).toBe(generic);
    expect(bookingErrorMessage(new Error('offline'))).toBe(generic);
    expect(bookingErrorMessage(null)).toBe(generic);
  });
});
