import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import type { Organization } from '../../shared/types/board';
import { OrganizationStore } from './organization.store';
import { JOIN_TIMEOUT_MS, OrganizationSwitcher } from './organization-switcher';
import { OrgTransition } from './org-transition';

const organization = (id: string, name: string, color = '#6366f1') =>
  ({ id, name, color, ownerId: 'ada' }) as Organization;

const acme = organization('acme', 'Acme', '#ef4444');
const globe = organization('globe', 'Globe', '#22c55e');

describe('OrganizationSwitcher', () => {
  let organizations: ReturnType<typeof signal<Organization[] | undefined>>;
  let currentOrgId: ReturnType<typeof signal<string | null>>;
  let store: { switchTo: ReturnType<typeof vi.fn> };
  let router: { url: string; navigateByUrl: ReturnType<typeof vi.fn> };
  let switcher: OrganizationSwitcher;
  let transition: OrgTransition;

  beforeEach(() => {
    organizations = signal<Organization[] | undefined>([acme, globe]);
    currentOrgId = signal<string | null>('acme');
    store = { switchTo: vi.fn((id: string) => currentOrgId.set(id)) };
    router = { url: '/dashboard', navigateByUrl: vi.fn().mockResolvedValue(true) };
    TestBed.configureTestingModule({
      providers: [
        {
          provide: OrganizationStore,
          useValue: {
            ...store,
            organizations,
            currentOrgId,
            currentOrg: () => organizations()?.find((org) => org.id === currentOrgId()) ?? null,
          },
        },
        { provide: Router, useValue: router },
      ],
    });
    switcher = TestBed.inject(OrganizationSwitcher);
    transition = TestBed.inject(OrgTransition);
  });

  /** Plays the transition through as the overlay would. */
  function playThrough() {
    const playing = transition.current()!;
    playing.midpoint();
    playing.finish();
    return playing;
  }

  it('plays the switch from the current organization to the new one, switching at the midpoint', async () => {
    const switched = switcher.switchTo('globe');

    expect(switcher.switching()).toBe(true);
    const playing = transition.current()!;
    expect(playing.from).toEqual({ name: 'Acme', color: '#ef4444' });
    expect(playing.to).toEqual({ name: 'Globe', color: '#22c55e' });
    expect(store.switchTo).not.toHaveBeenCalled();

    playThrough();
    await switched;

    expect(store.switchTo).toHaveBeenCalledWith('globe');
    expect(switcher.switching()).toBe(false);
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('plays the switch from nowhere when no organization is current yet', async () => {
    currentOrgId.set(null);
    const switched = switcher.switchTo('globe');

    expect(transition.current()!.from).toBeNull();
    playThrough();
    await switched;
  });

  it.each([
    ['/board/abc', '/board'],
    ['/rooms/office-1?tab=rooms', '/rooms'],
  ])('leaves %s, which belongs to the organization left, for %s', async (url, home) => {
    router.url = url;
    const switched = switcher.switchTo('globe');
    playThrough();
    await switched;

    expect(router.navigateByUrl).toHaveBeenCalledWith(home);
  });

  it("stays on the page when asked, for one of the new organization's own boards", async () => {
    router.url = '/board/abc';
    const switched = switcher.switchTo('globe', { stay: true });
    playThrough();
    await switched;

    expect(store.switchTo).toHaveBeenCalledWith('globe');
    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it('stays on pages every organization has', async () => {
    router.url = '/rooms';
    const switched = switcher.switchTo('globe');
    playThrough();
    await switched;

    expect(router.navigateByUrl).not.toHaveBeenCalled();
  });

  it("does nothing for the current organization, one that isn't theirs, or while switching", async () => {
    await switcher.switchTo('acme');
    await switcher.switchTo('nowhere');
    expect(transition.current()).toBeNull();

    organizations.set(undefined);
    await switcher.switchTo('globe');
    expect(transition.current()).toBeNull();

    organizations.set([acme, globe]);
    const switched = switcher.switchTo('globe');
    const playing = transition.current();
    await switcher.switchTo('globe');
    expect(transition.current()).toBe(playing);
    playThrough();
    await switched;
  });

  describe('to an organization just joined', () => {
    it('switches once it turns up among theirs', async () => {
      const fresh = organization('fresh', 'Fresh');
      const switched = switcher.switchToWhenJoined('fresh');
      TestBed.tick();
      expect(transition.current()).toBeNull();

      organizations.set([acme, fresh, globe]);
      TestBed.tick();
      await vi.waitFor(() => expect(transition.current()?.to.name).toBe('Fresh'));
      playThrough();
      await switched;

      expect(store.switchTo).toHaveBeenCalledWith('fresh');
    });

    it('gives up if it never does', async () => {
      vi.useFakeTimers();
      try {
        const switched = switcher.switchToWhenJoined('never');
        TestBed.tick();
        await vi.advanceTimersByTimeAsync(JOIN_TIMEOUT_MS);
        await switched;

        expect(transition.current()).toBeNull();
        expect(store.switchTo).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
