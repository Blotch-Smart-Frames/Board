import { Routes, type UrlMatcher } from '@angular/router';
import { AgendaPage } from './features/agenda/agenda-page';
import { ConnectPage } from './features/connect/connect-page';
import { DashboardPage } from './features/dashboard/dashboard-page';
import { BoardWorkspace } from './layout/board-workspace/board-workspace';

export const loadRoomsPage = () =>
  import('./features/rooms/rooms-page/rooms-page').then((m) => m.RoomsPage);

export const loadOrganizationSettingsPage = () =>
  import('./features/organizations/organization-settings/organization-settings-page').then(
    (m) => m.OrganizationSettingsPage,
  );

export const loadWalkUpPage = () =>
  import('./features/rooms/walk-up-page/walk-up-page').then((m) => m.WalkUpPage);

/**
 * Matches `page` followed by up to one segment per name in `params`, each
 * bound to its name. One route for every depth keeps the page on screen as you
 * move between them. With a route per depth, the router would destroy the page
 * and build it again, and the new one paints once before its first change
 * detection, without its bindings, so its sidebar jumps.
 */
export function pageWithOptionalParams(page: string, ...params: string[]): UrlMatcher {
  return (segments) => {
    if (segments[0]?.path !== page || segments.length > params.length + 1) return null;
    const posParams = Object.fromEntries(
      segments.slice(1).map((segment, i) => [params[i], segment]),
    );
    return { consumed: segments, posParams };
  };
}

/** `board` and `board/:boardId`. */
export const boardPaths = pageWithOptionalParams('board', 'boardId');

/** `rooms`, `rooms/:officeId` and `rooms/:officeId/:roomId`. */
export const roomsPaths = pageWithOptionalParams('rooms', 'officeId', 'roomId');

// `boardId` binds straight to BoardStore via ActivatedRoute (see board.store.ts),
// replacing the source app's hand-rolled useBoardIdFromUrl.
export const routes: Routes = [
  { path: '', component: DashboardPage },
  { path: 'agenda', component: AgendaPage },
  { matcher: boardPaths, component: BoardWorkspace },
  // Meeting rooms. `officeId` and `roomId` bind to OfficeStore via ActivatedRoute (see office.store.ts).
  { matcher: roomsPaths, loadComponent: loadRoomsPage },
  // The current organization's settings, people and roles.
  { path: 'organization', loadComponent: loadOrganizationSettingsPage },
  // The page behind a room's QR code. Public: see core/config/public-paths.ts.
  { path: 'r/:officeId/:roomId', loadComponent: loadWalkUpPage },
  // OAuth consent screen for AI apps connecting through the MCP server.
  { path: 'connect', component: ConnectPage },
];
