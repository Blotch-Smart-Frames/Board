import type { Request as FunctionsRequest } from "firebase-functions/v2/https";

/** The bits of Express's response object the adapter writes to. */
export type NodeLikeResponse = {
  status(code: number): unknown;
  setHeader(name: string, value: string): unknown;
  write(chunk: Uint8Array): unknown;
  end(): unknown;
};

/**
 * Rebuild the incoming request as a web-standard `Request`. Firebase has
 * already consumed the body stream, so the raw bytes come from `rawBody`.
 * `originalUrl` keeps the full path Hosting forwarded (e.g. `/mcp`).
 */
export function toWebRequest(req: FunctionsRequest, origin: string): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  return new Request(new URL(req.originalUrl || req.url, origin), {
    method: req.method,
    headers,
    body: hasBody && req.rawBody?.length ? new Uint8Array(req.rawBody) : undefined,
  });
}

/** Stream a web-standard `Response` back through Express. */
export async function sendWebResponse(
  res: NodeLikeResponse,
  response: Response,
): Promise<void> {
  res.status(response.status);
  response.headers.forEach((value, name) => {
    res.setHeader(name, value);
  });
  if (response.body) {
    for await (const chunk of response.body) res.write(chunk);
  }
  res.end();
}
