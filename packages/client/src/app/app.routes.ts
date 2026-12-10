import { Routes } from '@angular/router';
import { AgendaPage } from './features/agenda/agenda-page';
import { ConnectPage } from './features/connect/connect-page';
import { DashboardPage } from './features/dashboard/dashboard-page';
import { BoardWorkspace } from './layout/board-workspace/board-workspace';

export const loadRoomsPage = () =>
  import('./features/rooms/rooms-page/rooms-page').then((m) => m.RoomsPage);

export const loadWalkUpPage = () =>
  import('./features/rooms/walk-up-page/walk-up-page').then((m) => m.WalkUpPage);

// `boardId` binds straight to BoardStore via ActivatedRoute (see board.store.ts),
// replacing the source app's hand-rolled useBoardIdFromUrl.
export const routes: Routes = [
  { path: '', component: DashboardPage },
  { path: 'agenda', component: AgendaPage },
  { path: 'board', component: BoardWorkspace },
  { path: 'board/:boardId', component: BoardWorkspace },
  // Meeting rooms. `officeId` and `roomId` bind to OfficeStore via ActivatedRoute (see office.store.ts).
  { path: 'rooms', loadComponent: loadRoomsPage },
  { path: 'rooms/:officeId', loadComponent: loadRoomsPage },
  { path: 'rooms/:officeId/:roomId', loadComponent: loadRoomsPage },
  // The page behind a room's QR code. Public: see core/config/public-paths.ts.
  { path: 'r/:officeId/:roomId', loadComponent: loadWalkUpPage },
  // OAuth consent screen for AI apps connecting through the MCP server.
  { path: 'connect', component: ConnectPage },
];
