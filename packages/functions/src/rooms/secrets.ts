import { defineSecret } from "firebase-functions/params";

/**
 * Signs door links (see door-token.ts). Set with
 * `firebase functions:secrets:set DOOR_TOKEN_SECRET` to a long random value.
 * Changing it retires every door link and printed QR code at once.
 */
export const DOOR_TOKEN_SECRET = defineSecret("DOOR_TOKEN_SECRET");
