/**
 * A minimal MCP client over Streamable HTTP, enough to call Board's tools the way an AI app does:
 * JSON-RPC posted to `/mcp` with the app's access token, the answer read from either a JSON body or
 * a server-sent event stream, whichever the server picks.
 */
import { type APIRequestContext, type APIResponse, expect } from "@playwright/test";

import { MCP_URL } from "./oauth-client";

/**
 * The protocol revision the client speaks, sent with every request after the first, as the
 * specification asks.
 */
export const PROTOCOL_VERSION = "2025-06-18";

type JsonRpcResponse = {
  readonly jsonrpc: "2.0";
  readonly id: number;
  readonly result?: Record<string, unknown>;
  readonly error?: { readonly code: number; readonly message: string };
};

/**
 * What a tool answered: the structured result it returned, or the text it explained a refusal
 * with.
 */
export type ToolResult<T> =
  | { readonly isError: false; readonly result: T }
  | { readonly isError: true; readonly message: string };

let nextId = 1;

/**
 * Posts one JSON-RPC request to the MCP endpoint and returns the raw response, for a test that
 * looks at the HTTP exchange itself.
 */
export function postMcp(
  request: APIRequestContext,
  accessToken: string | undefined,
  method: string,
  params: Record<string, unknown> = {},
): Promise<APIResponse> {
  return request.post(MCP_URL, {
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      ...(method === "initialize" ? {} : { "Mcp-Protocol-Version": PROTOCOL_VERSION }),
    },
    data: { jsonrpc: "2.0", id: nextId++, method, params },
  });
}

/**
 * Reads the JSON-RPC response out of a body that is either the response itself or an event
 * stream carrying it.
 */
async function readJsonRpc(response: APIResponse): Promise<JsonRpcResponse> {
  const text = await response.text();
  if (!(response.headers()["content-type"] ?? "").includes("text/event-stream")) {
    return JSON.parse(text) as JsonRpcResponse;
  }
  const data = text
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .find((line) => line.startsWith("{") && line.includes('"id"'));
  if (!data) throw new Error(`No JSON-RPC response in the event stream: ${text}`);
  return JSON.parse(data) as JsonRpcResponse;
}

/**
 * Sends a JSON-RPC request that should succeed, and resolves to its result.
 */
export async function rpc<T = Record<string, unknown>>(
  request: APIRequestContext,
  accessToken: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const response = await postMcp(request, accessToken, method, params);
  expect(response.status(), await response.text()).toBe(200);
  const body = await readJsonRpc(response);
  expect(body.error, JSON.stringify(body.error)).toBeUndefined();
  return body.result as T;
}

/**
 * Opens a session as an app does on connecting: `initialize`, then the `initialized`
 * notification. Board's endpoint is stateless, so this is a handshake rather than a session it
 * keeps, and every later request stands on its own.
 */
export async function initialize(
  request: APIRequestContext,
  accessToken: string,
): Promise<{
  readonly protocolVersion: string;
  readonly serverInfo: { readonly name: string; readonly title?: string };
  readonly instructions?: string;
  readonly capabilities: Record<string, unknown>;
}> {
  const result = await rpc<{
    protocolVersion: string;
    serverInfo: { name: string; title?: string };
    instructions?: string;
    capabilities: Record<string, unknown>;
  }>(request, accessToken, "initialize", {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "board-e2e", version: "1.0.0" },
  });
  const notified = await request.post(MCP_URL, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
      "Mcp-Protocol-Version": PROTOCOL_VERSION,
    },
    data: { jsonrpc: "2.0", method: "notifications/initialized" },
  });
  expect(notified.status(), await notified.text()).toBe(202);
  return result;
}

/**
 * Calls one of Board's tools as the app holding `accessToken`.
 */
export async function callTool<T = Record<string, unknown>>(
  request: APIRequestContext,
  accessToken: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<ToolResult<T>> {
  const result = await rpc<{
    isError?: boolean;
    structuredContent?: T;
    content?: { type: string; text: string }[];
  }>(request, accessToken, "tools/call", { name, arguments: args });
  if (result.isError) {
    return { isError: true, message: result.content?.map(({ text }) => text).join("\n") ?? "" };
  }
  return { isError: false, result: result.structuredContent as T };
}

/**
 * Calls a tool that a test needs to succeed, and resolves to what it returned.
 */
export async function callToolOk<T = Record<string, unknown>>(
  request: APIRequestContext,
  accessToken: string,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const answer = await callTool<T>(request, accessToken, name, args);
  if (answer.isError) throw new Error(`${name} refused: ${answer.message}`);
  return answer.result;
}
