import { TestBed } from '@angular/core/testing';
import { FEATURES } from './core/config/features';
import { AgendaPage } from './features/agenda/agenda-page';
import { ConnectPage } from './features/connect/connect-page';
import { DashboardPage } from './features/dashboard/dashboard-page';
import { RoomsPage } from './features/rooms/rooms-page/rooms-page';
import { WalkUpPage } from './features/rooms/walk-up-page/walk-up-page';
import { BoardWorkspace } from './layout/board-workspace/board-workspace';
import { loadRoomsPage, loadWalkUpPage, roomsEnabled, routes } from './app.routes';

describe('app routes', () => {
  it('maps every top-level path to its expected component', () => {
    expect(routes).toEqual([
      { path: '', component: DashboardPage },
      { path: 'agenda', component: AgendaPage },
      { path: 'board', component: BoardWorkspace },
      { path: 'board/:boardId', component: BoardWorkspace },
      { path: 'rooms', canMatch: [roomsEnabled], loadComponent: loadRoomsPage },
      { path: 'rooms/:officeId', canMatch: [roomsEnabled], loadComponent: loadRoomsPage },
      { path: 'rooms/:officeId/:roomId', canMatch: [roomsEnabled], loadComponent: loadRoomsPage },
      { path: 'r/:officeId/:roomId', canMatch: [roomsEnabled], loadComponent: loadWalkUpPage },
      { path: 'connect', component: ConnectPage },
    ]);
  });

  it('lazy-loads the rooms and walk-up pages', async () => {
    expect(await loadRoomsPage()).toBe(RoomsPage);
    expect(await loadWalkUpPage()).toBe(WalkUpPage);
  });

  it('only matches the rooms routes while the feature is on', () => {
    TestBed.configureTestingModule({
      providers: [{ provide: FEATURES, useValue: { rooms: true } }],
    });
    expect(TestBed.runInInjectionContext(roomsEnabled)).toBe(true);

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: FEATURES, useValue: { rooms: false } }],
    });
    expect(TestBed.runInInjectionContext(roomsEnabled)).toBe(false);
  });
});
