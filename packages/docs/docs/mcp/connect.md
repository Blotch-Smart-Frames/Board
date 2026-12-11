---
sidebar_position: 2
---

# Connect an assistant

Every assistant connects the same way: add Board's MCP server by its URL, then sign in to Board in your browser and choose **Allow**.

```text
https://board-by-blotch.web.app/mcp
```

## Claude Code

```bash
claude mcp add --transport http board https://board-by-blotch.web.app/mcp
```

Then run `/mcp` in Claude Code, choose `board`, and authenticate. Add `--scope user` to have Board in every project, not just this one.

To teach Claude Code how Board works as well, install the [agent skill](./agent-skill.md).

## Claude

In Claude on the web or the desktop app:

1. Open **Settings**, then **Connectors**.
2. Add a custom connector with the URL `https://board-by-blotch.web.app/mcp`.
3. Choose **Connect**, and sign in to Board.

## ChatGPT

1. In ChatGPT's settings, turn on developer mode for apps and connectors.
2. Create a connector with the URL `https://board-by-blotch.web.app/mcp`, and OAuth for authentication.
3. Sign in to Board when ChatGPT asks.

## Cursor

Add Board to `~/.cursor/mcp.json`, or to `.cursor/mcp.json` in a project:

```json
{
  "mcpServers": {
    "board": { "url": "https://board-by-blotch.web.app/mcp" }
  }
}
```

Cursor asks you to sign in to Board the first time it uses the server.

## VS Code

Add Board to `.vscode/mcp.json` in a workspace:

```json
{
  "servers": {
    "board": { "type": "http", "url": "https://board-by-blotch.web.app/mcp" }
  }
}
```

Then start the server from the file, and sign in to Board when VS Code asks.

## Other clients

Any client that supports remote MCP servers with OAuth can connect with the URL alone. Board accepts clients that register themselves (Dynamic Client Registration) and clients that identify themselves with a Client ID Metadata Document. See [Authorization](./authorization.md).

To try the server by hand, use the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
npx @modelcontextprotocol/inspector
```

Choose **Streamable HTTP**, enter the URL, and connect.

## Approving the connection

When an assistant connects, Board opens its connect page, **Connect** _the assistant_ **to Board**, in your browser. Sign in with Google if you haven't, check the account shown is the one you want the assistant to use, and read what it's asking for. Then choose **Allow**, or **Cancel** to refuse.

If the page says **This app runs on your computer**, the assistant is a program on your computer, such as Claude Code. Only continue if you started connecting it yourself.

Once you allow it, the assistant stays signed in: it refreshes its access on its own, and stays connected as long as it's used at least every 90 days.

## Disconnecting

Remove Board from the assistant, such as with `claude mcp remove board` in Claude Code, or by removing the connector in Claude's or ChatGPT's settings. A well-behaved client revokes its tokens with Board when you do. A connection that's not used for 90 days ends on its own.
