# Using Reno

## Accounts and devices

Choose **Create an account**. Sign in with the same email and password in another browser to access your workspaces.

To link Claude Code or Cursor, choose **Link agents** in Reno, copy the setup command, and paste it into a terminal on the device you want to link. The command uses `npx` and requires Node.js 22.18 or newer. It installs a persistent collector under your user account and adds hooks to the Claude profiles it discovers. Run a fresh setup command on an existing device to upgrade its collector.

## Cursor's agent (beta)

When Cursor is installed, the same setup command also adds Reno to `~/.cursor/hooks.json` (next to any hooks you already have), so actions by Cursor's own agent are captured and shown as **Cursor**. Reno only runs for shell and MCP calls, never for file reads or edits. Cursor also runs Claude Code's hooks by default; Reno ignores those calls, so nothing is recorded twice. A failed MCP call is recorded only when its tool name names the app, because Cursor doesn't report the server for failures. `logout` removes Reno's Cursor hooks and keeps yours.

## Databases

When an agent changes a database that isn't on your machine, Reno records the statement, with the database's logo. It sees MCP tools for Supabase, Neon, PlanetScale, MongoDB, Redis, Prisma, PostgreSQL and MySQL, and the commands `psql`, `mysql`, `mongosh`, `redis-cli`, `prisma migrate deploy`, `supabase db push`, `neonctl`, `pscale` and Rails migrations with `RAILS_ENV=production`. No database credentials are needed: Reno reads what the agent sent, not the database.

Reads and databases on your own machine (`localhost`, Docker services, SQLite, `prisma migrate dev`) are never recorded. A shell client counts as remote only when the command names a remote host or connection string; `psql "$DATABASE_URL"` doesn't show where it points, so it is skipped. A PostgreSQL, MySQL, MongoDB or Redis MCP server doesn't say where it points either, so Reno keeps only its schema and destructive changes, without an alert. Destructive changes (deleting every row, dropping a table or column, emptying a table, resetting a database, deleting a branch) and changes Reno can tell are on production go to **Needs attention**; change that under **Settings → Capture and claims → Databases**. Database changes can't be undone from Reno.

## Money and production

Some agent actions are rare but can cost money or take production down. Reno records them as **Money and production**, from the command or MCP tool the agent used, without the service's credentials:

- **Payments:** Stripe changes in live mode, such as refunds, charges and subscription changes (the `stripe` CLI with `--live` or a live key, and Stripe's MCP tools).
- **DNS:** records added, changed or deleted in Cloudflare (`flarectl` and Cloudflare's MCP tools), Route 53 or Cloud DNS.
- **Infrastructure:** `terraform`/`tofu`/`terragrunt apply` and `destroy`, `kubectl` and `helm` changes, and deletes with `aws`, `gcloud` and `gsutil` (also through their MCP tools).
- **Packages:** `npm`, `pnpm`, `yarn` and `bun publish`, and `npm unpublish`.

Stripe's test mode, reads, dry runs, and clusters, endpoints or registries on your own machine (kind, minikube, Docker Desktop, `localhost`) are never recorded. Payments, DNS, deleted infrastructure and published packages go to **Needs attention**; a Terraform apply or a Kubernetes change is recorded without an alert. Change that under **Settings → Capture and claims → Money and production**. Reno can't undo these changes.

A Vercel deployment to production (`vercel --prod`, `--target production`, `promote`, `rollback`, or a production target in Vercel's MCP tools) is recorded as **Deployed to production** and goes to Needs attention; a preview deployment is recorded quietly.

## Workspaces and folders

Open the workspace menu at the top of the sidebar and choose **New workspace**. To link a folder, open **Settings → Devices → Link folder**. Select a device and paste the full path, for example using **Copy as path** in Windows Explorer. Start or resume Claude Code on that device to confirm the link. Use a parent folder to cover its subfolders. If two linked folders overlap, the most specific folder wins. Activity from unmatched folders is ignored.

Each workspace has its own sessions, actions, integrations, and capture settings. Earlier activity and settings are available in **Personal**. Run setup once per device and link each device’s local folders to the appropriate workspace in Reno.

## Capture rules

Use **Settings → Capture and claims** to skip a category, record it, or record it and put it in **Needs attention**. The last option gives successful actions such as force-pushes a place in the existing review queue. Changes apply to new actions.

## Comments

Comment cards show the body, destination, and direct link when Claude Code reports them. For an action with an exact comment reference, use **Load from GitHub** or **Load from Linear** to read the current comment through that workspace’s connection. This is useful for GitHub CLI comments submitted with a body file. Run a fresh setup command to upgrade an existing collector and capture the new details.

## Workflows: alerts, digests and follow-ups

**Workflows** decide what Reno does when something happens: when a claim isn't true, a write fails, a Sentry error comes back, a session ends, or on a schedule. They live under **Automate** in the sidebar: **Workflows**, **Runs** and **Templates**. Their settings are in **Settings → Automation**.

Start from a template on the **Templates** page (for example **Ping me when a claim is false**, **Check CI on pull requests agents open** or **Daily digest**), fill in the blanks, and turn it on. Templates are grouped into alerts, checks (your own reasons to put something in Needs attention), follow-ups, auto-fix and digests. A workflow can send a Slack message or an email, put an item in Needs attention (the card then says **Workflow: <name>**), check a claim again, or check CI, a pull request, a branch or Sentry and go a different way on each result; the message says what the check found. Give a Slack message or email your own headline with fields such as `{repository}` or `{claim}`, and choose a detailed or short message; the step shows a preview.

In the editor, press **+** at the end of a step to add the next one, already connected, and **Tidy up** to line the steps up. **Ask me first** pauses a workflow until you approve or decline (on the item's card, the Workflows page or the run), **Only once per…** lets a run through once per hour (or another period) per repository, app or item, and **Stop** ends a branch or the whole run. **Dry run**, under the canvas, runs the workflow on a recent event and shows what each step would do, including the exact message, without sending or changing anything.

**Ask Reno** builds the workflow from a description. Reno adds the steps on the canvas as you watch; review the draft, then apply it (Undo takes it back), discard it, or ask for changes. **New chat** starts over, and **Chats** lists earlier ones. It never turns a workflow on, switches on steps that delete or post, or chooses where Slack messages go. Your message and the workflow's steps go to the AI this Reno server is set up with, the same one that reads claims.

Steps that delete or post on their own (**Undo the agent's action**, **Post the correction**) run only on claims Reno confirmed are false, only after you switch them on or approve them with **Ask me first**, and only after a cancel window you can stop from the run history or the item's card. Reno can't delete Slack messages. The **Runs** page lists every run, filtered by workflow, status and date; each workflow's **Runs** tab shows what every step did.

**Settings → Automation** pauses every workflow at once, switches off undo and corrections everywhere, sets the default Slack destination for templates and new Slack steps, and sets quiet hours: Slack messages and emails wait until they end, unless a step says to send right away. Notification settings from before workflows became equivalent workflows on their own.

Emails go to your Reno account's address. They come from this Reno server's sender, or from your own: connect **Email** in **Settings → Integrations** with a Resend API key and a sender on a domain you verified there. Reno sends you a test email when you connect.

The agent sends Slack messages as you, so Reno's Slack app can't delete or edit them. To undo or edit them from Reno, add **Your Slack account** to the Slack connection: a User OAuth Token (`xoxp-`) with the `chat:write` user scope, plus a history scope (such as `channels:history`) to edit. Reno uses it only on messages it recorded the agent sending, after you confirm, and posts corrections as you unless you switch that off. See [slack-as-you.md](slack-as-you.md).

Slack posting uses `chat:write`. DMs use `users:read` and `im:write`, and **Send to me** uses `users:read.email`. For a channel, invite the connected Slack app and allow `channels:read` for public channels or `groups:read` for private channels.

## The collector on your machine

From a clone of this repository:

```sh
pnpm collect status
pnpm collect logout
```
