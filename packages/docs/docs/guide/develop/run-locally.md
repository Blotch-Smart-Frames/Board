---
sidebar_position: 1
---

# Run Board locally

Board's code is open source, on [GitHub](https://github.com/Blotch-Smart-Frames/Board). It's an npm workspaces monorepo run with [Turborepo](https://turborepo.dev).

| Package                    | What it is                                                                                     |
| -------------------------- | ---------------------------------------------------------------------------------------------- |
| `packages/client`          | The Angular app, deployed to Firebase Hosting.                                                 |
| `packages/functions`       | Cloud Functions: the MCP server and its OAuth server, the room display API, bookings and sync. |
| `packages/model`           | Types and rules shared by the app and the functions.                                           |
| `packages/firestore-rules` | Tests of the Firestore and Storage security rules, against the emulators.                      |
| `packages/docs`            | This site.                                                                                     |
| `skills/board-by-blotch`   | The [agent skill](../../mcp/agent-skill.md).                                                   |

## Set up

You need Node.js 24 and npm 10.9.8, the version in `packageManager`.

```bash
git clone https://github.com/Blotch-Smart-Frames/Board.git
cd Board
npx npm@10.9.8 install
```

Use npm 10.9.8 for anything that changes `package-lock.json`: later versions drop the platform-specific packages Linux needs from the lockfile, which breaks installs in CI.

Copy `packages/client/src/environments/environment.example.ts` to `environment.ts` beside it, and fill in a Firebase web app's settings and a Google OAuth client id.

## Run the app

```bash
npm run dev
```

The app runs at `http://localhost:5173`.

## Test and check

```bash
npm test                 # Every package's unit tests
npm run test:rules       # Firestore and Storage rules, against the emulators (needs Java)
npm run lint
npm run format:check
npm run cspell
```

The functions' tests include the MCP server end to end, over real HTTP and the full OAuth flow, with the official MCP client.

## Work on the docs

```bash
npm run dev --workspace=@blotch/board-docs
```

The site runs at `http://localhost:3000/Board/`, and reloads as you edit the pages in `packages/docs/docs`. Search works only in a production build:

```bash
npm run build --workspace=@blotch/board-docs
npm run serve --workspace=@blotch/board-docs
```

The build fails on a broken link or anchor, so check it before opening a pull request. When you add or change an MCP tool, update both the agent skill's `references/tools.md` and this site's [Tools](../../mcp/tools.md) page: the functions' tests check both against the server.
