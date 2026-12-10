import { AgendaPage } from './features/agenda/agenda-page';
import { ConnectPage } from './features/connect/connect-page';
import { DashboardPage } from './features/dashboard/dashboard-page';
import { RoomsPage } from './features/rooms/rooms-page/rooms-page';
import { WalkUpPage } from './features/rooms/walk-up-page/walk-up-page';
import { BoardWorkspace } from './layout/board-workspace/board-workspace';
import { loadRoomsPage, loadWalkUpPage, routes } from './app.routes';

describe('app routes', () => {
  it('maps every top-level path to its expected component', () => {
    expect(routes).toEqual([
      { path: '', component: DashboardPage },
      { path: 'agenda', component: AgendaPage },
      { path: 'board', component: BoardWorkspace },
      { path: 'board/:boardId', component: BoardWorkspace },
      { path: 'rooms', loadComponent: loadRoomsPage },
      { path: 'rooms/:officeId', loadComponent: loadRoomsPage },
      { path: 'rooms/:officeId/:roomId', loadComponent: loadRoomsPage },
      { path: 'r/:officeId/:roomId', loadComponent: loadWalkUpPage },
      { path: 'connect', component: ConnectPage },
    ]);
  });

  it('lazy-loads the rooms and walk-up pages', async () => {
    expect(await loadRoomsPage()).toBe(RoomsPage);
    expect(await loadWalkUpPage()).toBe(WalkUpPage);
  });
});
