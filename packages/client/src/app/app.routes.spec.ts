import { Component, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, UrlSegment, provideRouter, type Route } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AgendaPage } from './features/agenda/agenda-page';
import { ConnectPage } from './features/connect/connect-page';
import { DashboardPage } from './features/dashboard/dashboard-page';
import { OrganizationSettingsPage } from './features/organizations/organization-settings/organization-settings-page';
import { RoomsPage } from './features/rooms/rooms-page/rooms-page';
import { WalkUpPage } from './features/rooms/walk-up-page/walk-up-page';
import { BoardWorkspace } from './layout/board-workspace/board-workspace';
import {
  boardPaths,
  loadOrganizationSettingsPage,
  loadRoomsPage,
  loadWalkUpPage,
  pageWithOptionalParams,
  roomsPaths,
  routes,
} from './app.routes';

const segments = (url: string) =>
  url
    .split('/')
    .filter(Boolean)
    .map((path) => new UrlSegment(path, {}));

const params = (matcher: ReturnType<typeof pageWithOptionalParams>, url: string) => {
  const match = matcher(segments(url), { segments: [] } as never, {} as Route);
  return (
    match && Object.fromEntries(Object.entries(match.posParams ?? {}).map(([k, v]) => [k, v.path]))
  );
};

describe('app routes', () => {
  it('maps every top-level path to its expected component', () => {
    expect(routes).toEqual([
      { path: '', component: DashboardPage },
      { path: 'agenda', component: AgendaPage },
      { matcher: boardPaths, component: BoardWorkspace },
      { matcher: roomsPaths, loadComponent: loadRoomsPage },
      { path: 'organization', loadComponent: loadOrganizationSettingsPage },
      { path: 'r/:officeId/:roomId', loadComponent: loadWalkUpPage },
      { path: 'connect', component: ConnectPage },
    ]);
  });

  it('lazy-loads the rooms, walk-up and organization settings pages', async () => {
    expect(await loadRoomsPage()).toBe(RoomsPage);
    expect(await loadWalkUpPage()).toBe(WalkUpPage);
    expect(await loadOrganizationSettingsPage()).toBe(OrganizationSettingsPage);
  });

  it('matches the board page with and without a board', () => {
    expect(params(boardPaths, 'board')).toEqual({});
    expect(params(boardPaths, 'board/b1')).toEqual({ boardId: 'b1' });
    expect(params(boardPaths, 'board/b1/extra')).toBeNull();
    expect(params(boardPaths, 'boards')).toBeNull();
    expect(params(boardPaths, '')).toBeNull();
  });

  it('matches the rooms page at each depth', () => {
    expect(params(roomsPaths, 'rooms')).toEqual({});
    expect(params(roomsPaths, 'rooms/o1')).toEqual({ officeId: 'o1' });
    expect(params(roomsPaths, 'rooms/o1/r1')).toEqual({ officeId: 'o1', roomId: 'r1' });
    expect(params(roomsPaths, 'rooms/o1/r1/extra')).toBeNull();
    expect(params(roomsPaths, 'r/o1/r1')).toBeNull();
  });

  it('keeps the same page, with new params, as you move between its depths', async () => {
    @Component({ template: '' })
    class Page {
      readonly params = toSignal(inject(ActivatedRoute).paramMap, { requireSync: true });
    }
    TestBed.configureTestingModule({
      providers: [provideRouter([{ matcher: roomsPaths, component: Page }])],
    });
    const harness = await RouterTestingHarness.create();

    const page = await harness.navigateByUrl('/rooms', Page);
    expect(page.params().keys).toEqual([]);

    expect(await harness.navigateByUrl('/rooms/o1/r1', Page)).toBe(page);
    expect(page.params().get('roomId')).toBe('r1');

    expect(await harness.navigateByUrl('/rooms/o2', Page)).toBe(page);
    expect(page.params().get('officeId')).toBe('o2');
    expect(page.params().get('roomId')).toBeNull();
  });
});
