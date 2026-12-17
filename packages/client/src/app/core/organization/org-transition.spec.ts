import { TestBed } from '@angular/core/testing';
import { OrgTransition } from './org-transition';

const acme = { name: 'Acme', color: '#ef4444' };
const globe = { name: 'Globe', color: '#22c55e' };

describe('OrgTransition', () => {
  let transition: OrgTransition;

  beforeEach(() => {
    transition = TestBed.inject(OrgTransition);
  });

  it('plays nothing until asked', () => {
    expect(transition.current()).toBeNull();
  });

  it('shows a switch until it finishes, switching once however often the midpoint is reached', async () => {
    const midpoint = vi.fn();
    let done = false;
    const played = transition.play({ from: acme, to: globe, midpoint }).then(() => (done = true));

    const playing = transition.current()!;
    expect(playing.from).toEqual(acme);
    expect(playing.to).toEqual(globe);

    playing.midpoint();
    playing.midpoint();
    expect(midpoint).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(done).toBe(false);

    playing.finish();
    playing.finish();
    await played;
    expect(done).toBe(true);
    expect(midpoint).toHaveBeenCalledTimes(1);
    expect(transition.current()).toBeNull();
  });

  it('switches when a transition finishes without reaching its midpoint', async () => {
    const midpoint = vi.fn();
    const played = transition.play({ from: null, to: globe, midpoint });

    transition.current()!.finish();
    await played;

    expect(midpoint).toHaveBeenCalledTimes(1);
  });

  it('finishes the switch before when another is asked for, leaving the new one playing', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const firstPlayed = transition.play({ from: acme, to: globe, midpoint: first });
    const firstPlaying = transition.current()!;

    void transition.play({ from: globe, to: acme, midpoint: second });
    await firstPlayed;

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(transition.current()?.to).toEqual(acme);

    // The first finishing late takes nothing away from the second.
    firstPlaying.finish();
    expect(transition.current()?.to).toEqual(acme);
  });
});
