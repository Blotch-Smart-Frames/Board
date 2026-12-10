# Connecting Board's MCP server

Board's MCP server is at `https://board-by-blotch.web.app/mcp`. It's a remote server over HTTP, and signs people in with OAuth 2.1:

1. The client registers itself with Board.
2. It opens Board's connect page in a browser, where the user signs in to Board if they haven't, and approves or denies access.
3. Approving gives the client tokens for that user alone. They can do only what the user can do in Board.

Access tokens last an hour, and the client refreshes them on its own.

## Claude Code

```sh
claude mcp add --transport http board https://board-by-blotch.web.app/mcp
```

Then run `/mcp`, choose `board` and authenticate. Add `--scope user` to have Board in every project, not just this one.

## Claude

In Claude on the web or desktop, open **Settings**, then **Connectors**, and add a custom connector with the URL `https://board-by-blotch.web.app/mcp`. Choose **Connect** to sign in to Board.

## ChatGPT

Turn on developer mode in ChatGPT's connector settings, then create a connector with the URL `https://board-by-blotch.web.app/mcp` and OAuth sign-in.

## Cursor

In `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project:

```json
{
  "mcpServers": {
    "board": { "url": "https://board-by-blotch.web.app/mcp" }
  }
}
```

## VS Code

In `.vscode/mcp.json`:

```json
{
  "servers": {
    "board": { "type": "http", "url": "https://board-by-blotch.web.app/mcp" }
  }
}
```

## Other clients

Any client that supports remote MCP servers with OAuth sign-in can connect with the URL alone: Board accepts clients that register themselves (Dynamic Client Registration) or publish a Client ID Metadata Document.

If Board is served from another domain, use that domain's `/mcp`.

## What it can and can't do

Board's connect page lists what the user is approving:

- See their boards, lists, tasks, comments and team members.
- Create, edit, move, assign and delete tasks.
- Add comments, lists and labels.
- See their offices' meeting rooms, and book and cancel rooms for them.

It can't share a board, change who is on a board or in an office, check in to a meeting, extend or end one early, or read anyone's Google Calendar. Those happen in the app, or at the room's door.

## Disconnecting

Remove the server in the client, such as `claude mcp remove board` in Claude Code.
