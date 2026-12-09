import { inject } from '@angular/core';
import { Routes } from '@angular/router';
import { FEATURES } from './core/config/features';
import { AgendaPage } from './features/agenda/agenda-page';
import { ConnectPage } from './features/connect/connect-page';
import { DashboardPage } from './features/dashboard/dashboard-page';
import { BoardWorkspace } from './layout/board-workspace/board-workspace';

/** Matches the rooms routes only while the feature is switched on. */
export const roomsEnabled = () => inject(FEATURES).rooms;

export const loadRoomsPage = () =>
  import('./features/rooms/rooms-page/rooms-page').then((m) => m.RoomsPage);

// `boardId` binds straight to BoardStore via ActivatedRoute (see board.store.ts),
// replacing the source app's hand-rolled useBoardIdFromUrl.
export const routes: Routes = [
  { path: '', component: DashboardPage },
  { path: 'agenda', component: AgendaPage },
  { path: 'board', component: BoardWorkspace },
  { path: 'board/:boardId', component: BoardWorkspace },
  // Meeting rooms. `officeId` and `roomId` bind to OfficeStore via ActivatedRoute (see office.store.ts).
  { path: 'rooms', canMatch: [roomsEnabled], loadComponent: loadRoomsPage },
  { path: 'rooms/:officeId', canMatch: [roomsEnabled], loadComponent: loadRoomsPage },
  { path: 'rooms/:officeId/:roomId', canMatch: [roomsEnabled], loadComponent: loadRoomsPage },
  // OAuth consent screen for AI apps connecting through the MCP server.
  { path: 'connect', component: ConnectPage },
];
