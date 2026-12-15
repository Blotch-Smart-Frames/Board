# Board by Blotch

[![Tests](https://github.com/Blotch-Smart-Frames/Board/actions/workflows/test.yml/badge.svg)](https://github.com/Blotch-Smart-Frames/Board/actions/workflows/test.yml)
[![codecov](https://codecov.io/gh/Blotch-Smart-Frames/Board/graph/badge.svg)](https://codecov.io/gh/Blotch-Smart-Frames/Board)
[![Docs](https://github.com/Blotch-Smart-Frames/Board/actions/workflows/deploy-docs.yml/badge.svg)](https://blotch-smart-frames.github.io/Board/)

A simple, visual way to organize your work. Create boards, add tasks, and drag them across columns to track progress — just like sticky notes on a whiteboard, but better.

**Documentation:** https://blotch-smart-frames.github.io/Board/, covering the app, meeting rooms, Blotch smart frames as door displays, the MCP server and the room display API.

## What You Can Do

- **Organize with boards and lists** — Set up columns like "To Do", "In Progress", and "Done", then drag tasks between them as work moves forward.
- **Collaborate with your team** — Share a board with others and see who's online in real time.
- **Label and categorize** — Tag tasks with color-coded labels and emoji so you can spot what matters at a glance.
- **Sync with Google Calendar** — Attach due dates to tasks and have them appear on your calendar automatically.
- **Sign in with Google** — No new account needed. Just sign in with your existing Google account.
- **Work from ChatGPT or Claude** — Connect an AI assistant to view your tickets and your team's, move and assign tasks, set deadlines and comment. Add `https://<app domain>/mcp` as a connector and approve access in Board. See [the MCP server docs](https://blotch-smart-frames.github.io/Board/mcp) and [packages/functions](packages/functions/README.md#mcp-server-chatgpt-claude).
- **Teach your AI agent Board** — `npx skills add Blotch-Smart-Frames/Board` installs the [Board by Blotch skill](skills/README.md) from [skills.sh](https://skills.sh), so agents such as Claude Code know how to connect, plan work and book rooms the way Board expects.

## Getting Started

1. Open the app and sign in with your Google account.
2. Create a new board from the sidebar.
3. Add lists (columns) to represent stages of your workflow.
4. Add tasks, drag them around, label them, and share the board with your team.

## Repository Layout

This repo is an [npm workspaces](https://docs.npmjs.com/cli/using-npm/workspaces) monorepo orchestrated with [Turborepo](https://turborepo.dev):

- [packages/client](packages/client) — Angular 22 app (primary, deployed to Firebase Hosting)
- [packages/functions](packages/functions) — Cloud Functions, including the MCP server for AI assistants
- [packages/model](packages/model) — Domain types shared by the client and functions
- [packages/docs](packages/docs) — The documentation site (Docusaurus), published to [GitHub Pages](https://blotch-smart-frames.github.io/Board/)
- [packages/e2e](packages/e2e) — End-to-end tests (Playwright) against the Firebase emulators, including Board as a Blotch frame's door display

Shared root files: [firebase.json](firebase.json), [firestore.rules](firestore.rules), [storage.rules](storage.rules), [turbo.json](turbo.json), and the CI workflows under [.github/workflows](.github/workflows).

## Common Commands

Install dependencies for every workspace:

```bash
npm install
```

Run the Angular client (primary):

```bash
npm run dev      # ng serve on http://localhost:5173
npm run build    # ng build → packages/client/dist/board/browser
npm test         # ng test
```

Run the end-to-end tests, in Docker (see [packages/e2e](packages/e2e/README.md)):

```bash
cd packages/e2e
npm run stack:build   # build the functions, the app's e2e build and the stack's images
npm run test:unix     # start the stack if needed, then run the suite in Chromium and Firefox
```

All of the scripts above delegate to `turbo run <task>` under the hood, so repeat runs with unchanged inputs are served from the local turbo cache in `.turbo/`.
