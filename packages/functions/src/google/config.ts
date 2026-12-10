import { defineSecret, defineString } from "firebase-functions/params";

/**
 * The OAuth client rooms connect Google accounts with. Its authorized
 * redirect URIs must include `<APP_URL>/api/google/oauth/callback`. Empty
 * leaves Google Calendar switched off.
 *
 * The default is Board's own "Board room calendars" client in the
 * board-by-blotch project, like APP_URL's default. It is set in code rather
 * than in a `.env` file because the functions deploy from `dist`, which the
 * build empties. A client ID isn't secret: Google shows it to everyone who
 * connects. Deploying somewhere else needs its own client, or empty.
 */
export const GOOGLE_OAUTH_CLIENT_ID = defineString("GOOGLE_OAUTH_CLIENT_ID", {
  default: "162024077116-n70gt9045o7eb36ie03ru9uj3l0od1hl.apps.googleusercontent.com",
  description: "OAuth client ID for connecting Google Calendar to offices. Empty turns it off.",
});

export const GOOGLE_OAUTH_CLIENT_SECRET = defineSecret("GOOGLE_OAUTH_CLIENT_SECRET");

/**
 * Encrypts stored Google refresh tokens: 32 random bytes, base64-encoded
 * (`openssl rand -base64 32`). Changing it disconnects every office.
 */
export const ROOMS_TOKEN_KEY = defineSecret("ROOMS_TOKEN_KEY");

export type GoogleOAuthConfig = {
  clientId: string;
  clientSecret: string;
  /** ROOMS_TOKEN_KEY. */
  tokenKey: string;
  /** Origin of the web app, which serves the OAuth callback. */
  appUrl: string;
};

/** Reads the params and secrets. Call only from functions they're bound to. */
export function googleOAuthConfig(appUrl: string): GoogleOAuthConfig {
  return {
    clientId: GOOGLE_OAUTH_CLIENT_ID.value(),
    clientSecret: GOOGLE_OAUTH_CLIENT_SECRET.value(),
    tokenKey: ROOMS_TOKEN_KEY.value(),
    appUrl,
  };
}
