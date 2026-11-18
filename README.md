# Reno

Reno records Claude Code tool actions from linked folders so you can review what happened in a session.

## Run locally

Use Node.js 22.18 or newer and pnpm 10.

```sh
pnpm install
pnpm dev
```

Open [Reno](http://127.0.0.1:5173) and choose **Create an account**. The launcher starts Convex and Vite. Sign in with the same email and password in another browser to access your workspaces.

To link Claude Code, choose **Copy setup command** in Reno and paste it into a terminal on the device you want to link. The command uses `npx` and requires Node.js 22.18 or newer. It installs a persistent collector under your user account and adds hooks to the Claude profiles it discovers. Run a fresh setup command on an existing device to upgrade its collector.

### Cursor's agent

When Cursor is installed, the same setup command also adds Reno to `~/.cursor/hooks.json` (next to any hooks you already have), so actions by Cursor's own agent are captured and shown as **Cursor**. Reno only runs for shell and MCP calls, never for file reads or edits. Cursor also runs Claude Code's hooks by default; Reno ignores those calls, so nothing is recorded twice. A failed MCP call is recorded only when its tool name names the app, because Cursor doesn't report the server for failures. `logout` removes Reno's Cursor hooks and keeps yours.

Open the workspace menu at the top of the sidebar and choose **New workspace**. To link a folder, open **Settings → Devices → Link folder**. Select a device and paste the full path, for example using **Copy as path** in Windows Explorer. Start or resume Claude Code on that device to confirm the link. Use a parent folder to cover its subfolders. If two linked folders overlap, the most specific folder wins. Activity from unmatched folders is ignored.

Each workspace has its own sessions, actions, integrations, and capture settings. Earlier activity and settings are available in **Personal**. Run setup once per device and link each device’s local folders to the appropriate workspace in Reno.

Use **Settings → Capture rules** to skip a category, record it, or record it and put it in **Needs attention**. The last option gives successful actions such as force-pushes a place in the existing review queue. Changes apply to new actions.

Comment cards show the body, destination, and direct link when Claude Code reports them. For an action with an exact comment reference, use **Load from GitHub** or **Load from Linear** to read the current comment through that workspace’s connection. This is useful for GitHub CLI comments submitted with a body file. Run a fresh setup command to upgrade an existing collector and capture the new details.

Connect Slack in **Settings → Integrations** and choose a DM or channel under **Notifications**. Each workspace can send alerts for **Needs attention only** or **All recorded actions**, with activity alerts off by default. Session summaries have their own toggle. Quiet hours apply to both kinds of notifications.

Slack posting uses `chat:write`. DMs use `users:read` and `im:write`, and **Send to me** uses `users:read.email`. For a channel, invite the connected Slack app and allow `channels:read` for public channels or `groups:read` for private channels.

```sh
pnpm collect status
pnpm collect logout
```

## Checks and component workshop

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm build:cli
pnpm exec playwright install chromium
pnpm test:e2e
pnpm storybook
```

The browser tests use a local development deployment. The collector test exercises Windows DPAPI and uses a temporary Claude Code settings directory. Set `RENO_TEST_CHANNEL=msedge` to run the suite against the installed Edge browser.

## Frontend structure

- `apps/web/src/routes` defines workspace routes and guards. The persistent shell is in `features/app-shell`.
- `apps/web/src/features` owns screens, request hooks, and feature logic. Import another feature through its `index.ts`.
- `apps/web/src/lib`, `hooks`, and `components` hold shared application code.
- `packages/ui` provides Radix-backed primitives, composed UI, and Tailwind design tokens. App screens use the `@reno/ui` entry point.
- Convex owns live workspace and inbox data. TanStack Query manages one-off requests and Slack directory pagination. Local hook state holds UI drafts and selections.

## Hosted setup

1. Create a Convex project and [configure Convex Auth](https://labs.convex.dev/auth/setup) with `SITE_URL`, `JWT_PRIVATE_KEY`, and `JWKS` on the deployment. To enable GitHub sign-in, register the hosted URL and set `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`. Set `AUTH_RESEND_KEY` and `RENO_AUTH_FROM` (a verified sender) to enable email verification and password recovery. [GitHub OAuth setup](https://labs.convex.dev/auth/config/oauth/github), [Email and password setup](https://labs.convex.dev/auth/config/passwords).
2. Set a random `RENO_ENCRYPTION_KEY` of at least 32 characters on Convex. Keep the encryption key stable across deploys.
3. Build the web app with `VITE_CONVEX_URL` set to the deployment’s client URL. Serve `apps/web/dist` from a host with an SPA fallback to `index.html`.
4. Optional, recommended: register the Reno GitHub App so GitHub is connected with least privilege instead of a personal token. Run `pnpm github-app:link https://your-reno-site` (add `--org <name>` to register it under an organization), open the link, then set `RENO_GITHUB_APP_ID`, `RENO_GITHUB_APP_CLIENT_ID`, `RENO_GITHUB_APP_CLIENT_SECRET`, `RENO_GITHUB_APP_SLUG` and `RENO_GITHUB_APP_PRIVATE_KEY` on Convex. See [docs/github-app.md](docs/github-app.md). Without it, GitHub uses a personal token, and Reno warns when the token can do more than it needs.
5. Manage optional service credentials in Reno’s Integrations page. Claude Code capture works once a device and folder are linked.
6. The web build serves a versioned collector package. Onboarding uses that package in a one-time `npx` setup command. The device needs to reach the hosted web app and Convex HTTP endpoint.

See [DECISIONS.md](DECISIONS.md) for data, credential, and API details.
