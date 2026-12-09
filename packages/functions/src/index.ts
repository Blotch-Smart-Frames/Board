// Firebase Functions entry point. Every export at the top level becomes a
// deployable function. Re-export new functions from their module here.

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
export { pingFrameHooks } from "./tasks/ping-frame-hooks";
export { roomsMinuteTick } from "./scheduled/rooms-minute-tick";
export { cleanupDeletedBoard } from "./triggers/cleanup-deleted-board";
export { cleanupDeletedOffice } from "./triggers/cleanup-deleted-office";
export { cleanupDeletedRoom } from "./triggers/cleanup-deleted-room";
export { pingOnRoomUpdate } from "./triggers/ping-on-room-update";
