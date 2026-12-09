/**
 * Paths of pages that work without signing in, such as the walk-up page
 * behind a room's QR code. The app shows them without its navigation or the
 * sign-in page.
 */
export const PUBLIC_PATH_PREFIXES = ['/r/'];

export function isPublicPath(path: string): boolean {
  return PUBLIC_PATH_PREFIXES.some((prefix) => path.startsWith(prefix));
}
