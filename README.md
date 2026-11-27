<h1 align="center">Reno</h1>

<p align="center"><strong>See what your AI coding agents did in your name, check what they told people, and undo it.</strong></p>

<p align="center">
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-blue"></a>
  <a href="https://github.com/abdelrahman-mohamed-010/reno/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/abdelrahman-mohamed-010/reno/actions/workflows/ci.yml/badge.svg"></a>
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen"></a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/reno-demo-dark.gif">
  <img src="docs/images/reno-demo-light.gif" alt="Claude Code works through a task with permission prompts off: it opens pull request #318, then tells #releases that #318 is merged and CI is green. Reno records each action as it lands, checks the message and marks it partly true, since CI passed but #318 is still open, with a reply ready for the thread. It also flags the agent dropping a production table.">
</picture>

---

Claude Code and Cursor now comment on pull requests, post in Slack and close Linear tickets **as you**. To everyone else, it looks like you did it. Reno is the record you check afterwards.

- **Captured agent actions, in one inbox.** Review comments, pull requests, Slack messages, Linear tickets, pushes and failed attempts from linked folders on your devices.
- **Claims, checked.** When an agent tells someone "#310 is merged and CI is green", Reno checks GitHub, Linear and Sentry and marks it true, partly true or false, with the evidence. If it changes later, for example an error comes back, you hear about it.
- **Undo.** Delete a comment or Slack message, close a pull request or trash a ticket the agent created, reopen a pull request or issue it closed, or mark a Sentry issue it resolved unresolved again, in one confirmed click. Slack messages need your own Slack account, since the agent sent them as you.
- **Needs attention, not noise.** Failures, wrong claims and destructive database changes go to the top. Everything else stays quiet unless you ask for it.
- **Workflows.** Decide what happens next: a Slack message or an email when a claim is false, a CI check on pull requests agents open, a second look an hour later, or a daily digest. Start from a template, or describe it and let Ask Reno build the draft.
- **Scoped integrations.** Your deployment uses the connections you configure to read evidence, send the Slack messages and emails your workflows ask for, and perform supported actions such as Undo or Post correction when you request them (or when a workflow you opted in does, after a cancel window). Stored integration tokens are encrypted.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/reno-inbox-dark.png">
  <img src="docs/images/reno-inbox-light.png" alt="Reno’s Needs attention inbox for the fictional Acme Corp workspace. Claude Code reports in Slack that a checkout timeout is fixed. Sentry records seven new events after the fix, so Reno marks the claim as stopped holding and suggests a reply in Slack. The list also shows a dropped database table, a false claim on a Linear issue and a failed Vercel deploy.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/reno-workflows-dark.png">
  <img src="docs/images/reno-workflows-light.png" alt="A Reno workflow on the canvas: when a claim couldn’t be fully checked, wait an hour and check it again. If the result changed, send a Slack message to #agent-alerts; if not, and you haven’t reviewed it, mark the item as needing attention.">
</picture>

Works with **Claude Code** and **Cursor's agent** (beta), checks against **GitHub**, **Linear**, **Slack** and **Sentry**, and records database changes in **Supabase**, **Neon**, **PlanetScale**, **PostgreSQL**, **MySQL**, **MongoDB** and **Redis**.

## Get started

**Reno Cloud:** a hosted version is coming soon.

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
  <img src="docs/images/reno-workflow.svg" alt="Claude Code and Cursor send tool actions to a local collector that redacts known secrets. The Reno backend stores activity in Convex and checks claims against GitHub, Linear and Sentry. The Inbox shows actions, evidence and suggested corrections.">
</picture>

The collector receives hook events from Claude Code and Cursor. From linked folders, it sends session metadata and supported shell and MCP activity to the Reno backend you paired it with. Captured activity can include selected tool arguments, outgoing message or comment text, and details from tool results. The collector redacts recognized secret formats and does not scan source files or chat transcripts.

## Who can access your data

`pnpm dev` runs your Reno backend locally. When you deploy your own copy, it stores activity and integration credentials in the Convex deployment you configured. Installing the collector or deploying Reno does not give the Reno maintainers access to that deployment, your machine, or your connected accounts.

Optional integrations make requests to the services you connect. If you enable AI claim checks, your backend sends captured text and relevant context to the AI provider you configured (Anthropic, Google, OpenAI, or an OpenAI-compatible server you choose), with your key. See [SECURITY.md](SECURITY.md) for the data flow and permission details.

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
