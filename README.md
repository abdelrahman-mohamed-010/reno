<h1 align="center">Reno</h1>

<p align="center"><strong>Run parallel coding agents without risking your name — or production.</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/abdelrahman-mohamed-010/reno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/abdelrahman-mohamed-010/reno/actions/workflows/ci.yml/badge.svg"></a>
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen"></a>
  <a href="https://tally.so/r/5X1x9N"><img alt="Reno Cloud Waitlist" src="https://img.shields.io/badge/Reno%20Cloud-Join%20waitlist-15171c"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/reno-demo-dark.gif">
  <img src="docs/images/reno-demo-light.gif" alt="Three parallel coding agent sessions run with permission prompts off — two Claude Code sessions and Cursor. They open pull request #318, post in #customers, push 3 commits straight to main, drop table legacy_orders, and move Linear ENG-214 to Done. Reno records every external action in one inbox, runs workflows to flag the #customers message and delete it in one click, flags the direct push to main and destructive database drop, and keeps routine updates quiet.">
</picture>

---

Run Claude Code, Cursor and Codex CLI in parallel with permission prompts off — without losing track of what goes out **as you**. Reno captures every pull request, Slack message, ticket, deploy and database write in one inbox, with one-click Undo and automated guardrails — without slowing your agents down.

- **One inbox across all your agents.** Pull requests, comments, Slack messages, Linear tickets, direct pushes, deploys and failed attempts from Claude Code, Cursor and Codex CLI across linked folders on your devices — grouped by session, with routine work kept quiet.
- **Money, production & database guardrails.** Records writes to PostgreSQL, MySQL, Supabase, Neon, PlanetScale, MongoDB and Redis — flagging destructive or production changes — alongside live Stripe charges and refunds, Cloudflare DNS edits, Terraform and Kubernetes applies, `npm publish` and Vercel production deploys, straight from CLI and MCP hooks without sharing cloud or database credentials.
- **Secret leaks & runaway loops.** Warns automatically if an agent pastes a secret into a public comment or Slack message, catches repetitive outbound loops, and pushes failed writes to the top of **Needs attention**.
- **One-click Undo.** Delete a comment or Slack message, close a pull request or trash a Linear ticket the agent created, remove a review request, reopen a pull request or issue it closed, or mark a Sentry issue unresolved again — always confirmed before acting. Slack messages use your own Slack account, since the agent sent them as you.
- **Workflows.** Automate what happens next: flag posts in sensitive channels or direct pushes to `main`, alert `#ops` or email you on production database drops, wait and escalate if you haven't reviewed an item, or send a daily digest. Start from a template, dry-run on past actions, or describe a rule and let Ask Reno draft it.
- **Optional claim checks.** Want an extra sanity check on status updates your agents send to teammates? Turn on optional claim checks to cross-reference GitHub, Linear and Sentry and draft a quick thread correction when reality differs.
- **Code stays local & scoped integrations.** File reads, code edits, local databases and chat transcripts never leave your machine, and the local collector redacts recognized secret formats before sending. Stored integration tokens are encrypted, and any workflow step that posts, closes or deletes stays off until you opt in (with optional approvals and a cancel window).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/reno-inbox-dark.png">
  <img src="docs/images/reno-inbox-light.png" alt="Reno’s Needs attention inbox for the fictional Acme Corp workspace. A Claude Code message in #customers is selected, showing why the Sensitive channels workflow flagged it, the exact text sent as you, its session timeline (opened pull request #318, sent message in #customers, updated ENG-214), and one-click Undo. The list also shows 3 commits pushed to main, a dropped table legacy_orders on acme-db, a live Stripe refund, and a failed Vercel deploy.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/reno-workflows-dark.png">
  <img src="docs/images/reno-workflows-light.png" alt="A Reno workflow on the canvas titled Guard production database changes: when an agent deletes data or changes a production database, mark the item as needing attention and alert #ops in Slack. In parallel, email you if data was deleted or dropped, and wait 30 minutes to ping #ops again if you haven’t reviewed it.">
</picture>

Works with **Claude Code**, **Cursor** and **Codex CLI**; connects with **GitHub**, **Slack**, **Linear** and **Sentry**; and captures production & database activity across **Stripe**, **Cloudflare**, **Vercel**, **Terraform**, **Kubernetes**, **npm**, **Supabase**, **Neon**, **PlanetScale**, **PostgreSQL**, **MySQL**, **MongoDB** and **Redis**.

## Get started

**Reno Cloud:** skip self-hosting — [join the early access waitlist](https://tally.so/r/5X1x9N).

**Run your own:** deploy to Vercel and Convex, with your own keys, in about 10 minutes. Follow [docs/self-hosting.md](docs/self-hosting.md).

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno&env=CONVEX_DEPLOY_KEY&envDescription=Production%20deploy%20key%20from%20your%20Convex%20project&envLink=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno%2Fblob%2Fmain%2Fdocs%2Fself-hosting.md&project-name=reno&repository-name=reno)

**Try it locally:** runs on your machine without a Vercel or Convex Cloud account.

```sh
pnpm install
pnpm dev
```

Open http://127.0.0.1:5173, create an account, choose **Link agents** and run the setup command it shows. You need Node.js 22.18 or newer and pnpm 10.

## How it works

<picture>
  <source media="(max-width: 640px)" srcset="docs/images/reno-workflow-mobile.svg">
  <img src="docs/images/reno-workflow.svg" alt="Coding agents send tool actions to a local collector that captures linked folders and redacts known secrets. The Reno backend stores activity in Convex, runs workflows, and optionally checks claims against GitHub, Linear and Sentry. The Inbox shows actions, flags and one-click Undo.">
</picture>

The collector listens passively to hook events from Claude Code, Cursor and Codex CLI — it never gates or slows down your sessions. From linked folders, it sends session metadata and supported external shell and MCP activity to the Reno backend you paired it with. Captured activity can include selected tool arguments, outgoing message or comment text, and details from tool results. The collector redacts recognized secret formats and never scans source files, local databases or chat transcripts.

## Who can access your data

`pnpm dev` runs your Reno backend locally. When you deploy your own copy, it stores activity and encrypted integration credentials in the Convex deployment you configured. Installing the collector or deploying Reno does not give the Reno maintainers access to that deployment, your machine, or your connected accounts.

Optional integrations make requests to the services you connect. If you enable optional AI claim checks, your backend sends captured text and relevant context to the AI provider you configured (Anthropic, Google, OpenAI, or an OpenAI-compatible server you choose), with your key. See [SECURITY.md](SECURITY.md) for the data flow and permission details.

## Docs

- [Using Reno](docs/using-reno.md): workspaces, folders, capture rules, workflows
- [Run your own Reno](docs/self-hosting.md): deploy, your own keys, updates
- [Claim checks](docs/claims.md): how Reno reads and verifies what agents say
- [GitHub App](docs/github-app.md): connecting GitHub with least privilege
- [Decisions](DECISIONS.md): data, credentials and API choices

## Contributing

Bug reports, fixes and new integrations are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) to set up the project and run the checks. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

Found a security problem? Please report it privately. See [SECURITY.md](SECURITY.md).

## License

Reno is licensed under the [GNU Affero General Public License v3.0](LICENSE). You can use, change and self-host it freely. If you run a changed version as a service for others, you must publish your changes under the same license. The collector in [`packages/cli`](packages/cli) is MIT-licensed, so it can be installed anywhere without restrictions.
