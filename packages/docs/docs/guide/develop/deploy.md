---
sidebar_position: 2
---

# Deploy

Pushes to `master` deploy themselves, each part when its files change:

| Workflow                   | Deploys                      | When these change                                    |
| -------------------------- | ---------------------------- | ---------------------------------------------------- |
| `deploy.yml`               | The app, to Firebase Hosting | Anything                                             |
| `deploy-functions.yml`     | Cloud Functions              | `packages/functions`, `packages/model`, the lockfile |
| `deploy-firestore.yml`     | Firestore rules and indexes  | `firestore.rules`, `firestore.indexes.json`          |
| `deploy-storage-rules.yml` | Storage rules                | `storage.rules`                                      |
| `deploy-docs.yml`          | This site, to GitHub Pages   | `packages/docs`, the lockfile                        |

Every workflow can also be run by hand from the repository's **Actions** tab.

## Hosting and the functions

Firebase Hosting serves the app, and sends these paths on its domain to Cloud Functions (see `firebase.json`):

| Path                                                                                               | Function | What it is                                                         |
| -------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------ |
| `/mcp`                                                                                             | `mcp`    | The [MCP server](../../mcp/index.md)                               |
| `/oauth/**`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/**` | `mcp`    | Its [OAuth server](../../mcp/authorization.md)                     |
| `/api/**`                                                                                          | `api`    | The [room display API](../../api/index.md), and Google's callbacks |

## Settings and secrets

CI deploys the functions without prompting, so every setting must exist before a deploy that uses it.

Settings are in `packages/functions/deploy.env`, which the build copies beside the functions:

| Setting                  | What it is                                                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_URL`                | The app's public origin. The MCP server's URL and the OAuth issuer are built from it, so if the app moves to another domain, change it here too. |
| `FRAME_HOOK_HOSTS`       | The hosts door displays may ask Board to push to. See [How live updates work](../../blotch/live-updates.md).                                     |
| `GOOGLE_OAUTH_CLIENT_ID` | The Google OAuth client for room calendars. Empty turns room calendars off.                                                                      |

Secrets are in Google Cloud Secret Manager. Set a new one before the deploy that first uses it:

```bash
firebase functions:secrets:set DOOR_TOKEN_SECRET --project board-by-blotch
```

| Secret                                                            | What it is                                                                        |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `DOOR_TOKEN_SECRET`                                               | Signs the tokens in rooms' QR codes and door links.                               |
| `ROOMS_TOKEN_KEY`                                                 | Encrypts offices' Google refresh tokens. Make one with `openssl rand -base64 32`. |
| `GOOGLE_OAUTH_CLIENT_SECRET`                                      | The room calendars OAuth client's secret.                                         |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM` | The Twilio account that sends WhatsApp messages about overdue tasks.              |

## This site

`deploy-docs.yml` builds this site and publishes it to GitHub Pages, at `https://blotch-smart-frames.github.io/Board/`. On a pull request that changes the site, it builds without publishing, so broken links show up before the merge.

The repository's **Settings › Pages** has its source set to **GitHub Actions**.
