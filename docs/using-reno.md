# Using Reno

## Accounts and devices

Choose **Create an account**. Sign in with the same email and password in another browser to access your workspaces.

To link Claude Code or Cursor, choose **Link agents** in Reno, copy the setup command, and paste it into a terminal on the device you want to link. The command uses `npx` and requires Node.js 22.18 or newer. It installs a persistent collector under your user account and adds hooks to the Claude profiles it discovers. Run a fresh setup command on an existing device to upgrade its collector.

## Cursor's agent

When Cursor is installed, the same setup command also adds Reno to `~/.cursor/hooks.json` (next to any hooks you already have), so actions by Cursor's own agent are captured and shown as **Cursor**. Reno only runs for shell and MCP calls, never for file reads or edits. Cursor also runs Claude Code's hooks by default; Reno ignores those calls, so nothing is recorded twice. A failed MCP call is recorded only when its tool name names the app, because Cursor doesn't report the server for failures. `logout` removes Reno's Cursor hooks and keeps yours.

## Workspaces and folders

Open the workspace menu at the top of the sidebar and choose **New workspace**. To link a folder, open **Settings → Devices → Link folder**. Select a device and paste the full path, for example using **Copy as path** in Windows Explorer. Start or resume Claude Code on that device to confirm the link. Use a parent folder to cover its subfolders. If two linked folders overlap, the most specific folder wins. Activity from unmatched folders is ignored.

Each workspace has its own sessions, actions, integrations, and capture settings. Earlier activity and settings are available in **Personal**. Run setup once per device and link each device’s local folders to the appropriate workspace in Reno.

## Capture rules

Use **Settings → Capture rules** to skip a category, record it, or record it and put it in **Needs attention**. The last option gives successful actions such as force-pushes a place in the existing review queue. Changes apply to new actions.

## Comments

Comment cards show the body, destination, and direct link when Claude Code reports them. For an action with an exact comment reference, use **Load from GitHub** or **Load from Linear** to read the current comment through that workspace’s connection. This is useful for GitHub CLI comments submitted with a body file. Run a fresh setup command to upgrade an existing collector and capture the new details.

## Slack alerts

Connect Slack in **Settings → Integrations** and choose a DM or channel under **Notifications**. Each workspace can send alerts for **Needs attention only** or **All recorded actions**, with activity alerts off by default. Session summaries have their own toggle. Quiet hours apply to both kinds of notifications.

Slack posting uses `chat:write`. DMs use `users:read` and `im:write`, and **Send to me** uses `users:read.email`. For a channel, invite the connected Slack app and allow `channels:read` for public channels or `groups:read` for private channels.

## The collector on your machine

From a clone of this repository:

```sh
pnpm collect status
pnpm collect logout
```
