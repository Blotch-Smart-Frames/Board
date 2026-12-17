// Firebase Functions entry point. Every export at the top level becomes a
// deployable function. Re-export new functions from their module here.

export { findUserByEmail } from "./callable/find-user-by-email";
export { migrateTask } from "./callable/migrate-task";
export { roomsAdmin } from "./callable/rooms-admin";
export { roomsBooking } from "./callable/rooms-booking";
export { roomsWalkUp } from "./callable/rooms-walk-up";
export {
  getMcpConnectRequest,
  decideMcpConnectRequest,
} from "./callable/mcp-connect";
export { api } from "./http/api";
export { mcp } from "./http/mcp";
export { escalatePastDue } from "./scheduled/escalate-past-due";
export { reconcileRoomCalendars } from "./scheduled/reconcile-room-calendars";
export { pingFrameHooks } from "./tasks/ping-frame-hooks";
export { syncRoomCalendar } from "./tasks/sync-room-calendar";
export { roomsMinuteTick } from "./scheduled/rooms-minute-tick";
export { cleanupDeletedBoard } from "./triggers/cleanup-deleted-board";
export { cleanupDeletedOffice } from "./triggers/cleanup-deleted-office";
export { cleanupDeletedOrganization } from "./triggers/cleanup-deleted-organization";
export { offboardOrganizationMember } from "./triggers/offboard-organization-member";
export { cleanupDeletedRoom } from "./triggers/cleanup-deleted-room";
export { mirrorBookingToGoogle } from "./triggers/mirror-booking-to-google";
export { pingOnRoomUpdate } from "./triggers/ping-on-room-update";
export { watchRoomCalendar } from "./triggers/watch-room-calendar";
