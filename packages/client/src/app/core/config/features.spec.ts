import { TestBed } from '@angular/core/testing';
import { FEATURES } from './features';

describe('FEATURES', () => {
  it('turns unfinished features on outside production builds', () => {
    expect(TestBed.inject(FEATURES)).toEqual({ rooms: true });
  });
});
