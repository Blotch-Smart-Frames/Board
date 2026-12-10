/** Where Blotch frames take pushes: https://live.blotch.app/hook/frame/<device>/widget/<install>. */
export const DEFAULT_FRAME_HOOK_HOSTS = ["live.blotch.app"];

const HOOK_PATH = /^\/hook\/frame\/[\w-]{1,128}\/widget\/[\w-]{1,128}$/;
const MAX_HOOK_URL_LENGTH = 512;

/**
 * The push address a display sent, if it's one Board will call: https, on an
 * allowed host, with no port, credentials, query or fragment, and a frame
 * widget's path. Anything else is refused, so the API can't be used to make
 * Board call arbitrary addresses. Returns the address rebuilt from its
 * checked parts.
 */
export function parseHookUrl(raw: string, hosts: readonly string[]): string | null {
  if (raw.length > MAX_HOOK_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const plain =
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.port &&
    !url.search &&
    !url.hash;
  if (!plain || !hosts.includes(url.hostname) || !HOOK_PATH.test(url.pathname)) return null;
  return `https://${url.hostname}${url.pathname}`;
}

/** `FRAME_HOOK_HOSTS`: comma-separated hosts, falling back to Blotch's. */
export function parseHookHosts(value: string): string[] {
  const hosts = value
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  return hosts.length > 0 ? hosts : DEFAULT_FRAME_HOOK_HOSTS;
}
