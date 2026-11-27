---
name: reno
description: Context for working on Reno, the open-source app that records what AI coding agents (Claude Code, Cursor) do in a person's name, checks what they told people, and offers Undo. Load before any Reno feature, fix, design or planning work, such as workflows, integrations, claims or the inbox, so the work fits the product, its principles and its codebase.
---

# Working on Reno

Read this before changing anything. It explains what Reno is for, the rules the product keeps, and where things
live. Details are in the linked docs; read the ones your task touches.

## What Reno is

AI coding agents now act **as the person**: they comment on pull requests, post in Slack and update Linear tickets.
To everyone else it looks like the person did it. Reno is the record they check afterwards:

- **Everything agents did, in one inbox:** comments, pull requests, Slack messages, Linear tickets, pushes, failed
  calls. Captured live from every linked machine.
- **Claims, checked:** when an agent tells people "#310 is merged and CI is green", Reno reads the message, checks
  GitHub, Linear and Sentry, and marks each statement true, partly true, false or can't tell, with evidence. If a
  result changes later (an error comes back), Reno says so.
- **Undo:** delete a comment, close a pull request or trash a ticket the agent created; reopen a pull request or issue
  it closed; mark a Sentry issue it resolved unresolved again. Always confirmed.
- **Editing:** fix a comment the agent posted from inside Reno, and see the agent's own later edits on the same card.

The mission is **"review what your agents did in seconds"**. Every feature should make that faster or more trustworthy.

### Business

- **Open source (AGPL-3.0)** on GitHub, with a hosted **Reno Cloud** SaaS planned. Self-hosting is free; the paid
  plan will carry team features and workflows. The collector (`packages/cli`) is MIT so it installs anywhere.
- Early goals: real users and GitHub stars first, then teams. The audience is developers who let agents act in Slack,
  GitHub and Linear with their own credentials.
- The strongest long-term position is **the record and control layer for everything agents do in your name**, not
  only a lie detector: as agents improve, the record, Undo and team visibility matter more.

## Product principles (keep these in every change)

1. **No false alarms.** A wrong "Not true" is worse than "can't tell". When Reno can't be sure, it changes nothing and
   says what it couldn't check. Matching a comment, linking a pull request or flagging a claim needs exact evidence.
2. **Honest about what wasn't checked.** Show "can't tell" and the reason; never imply something was verified.
3. **Never block the agent.** Reno observes after the fact. It doesn't gate, pause or approve agent actions.
4. **Least privilege.** Read access to check claims; write access only for an action the person confirms (Undo,
   corrections, edits). Tokens are encrypted; Reno warns when a token can do more than it needs.
5. **Small but perfect beats complex but buggy.** Handle the real cases fully before adding scope.
6. **Claims only for messages the agent sent to people** (Slack messages, comments, pull request bodies), not its
   chat with the person.
7. **The account sent it, the agent wrote it:** messages show the person's account "via Claude Code" (or Cursor).

## How it fits together

```
Claude Code / Cursor ─hooks─▶ collector (packages/cli, on the person's machine)
   ─▶ Convex backend (capture → inbox, claims, notifications) ─▶ web app (apps/web)
```

| Folder | What lives there |
| --- | --- |
| `apps/web` | React + Vite app. Screens and logic in `src/features/<feature>`; import other features through their `index.ts`. |
| `convex/` | Backend, organized by domain. **Read [`convex/README.md`](../../../convex/README.md) first.** |
| `packages/core` | Logic shared by server, app and collector: capture rules, claims grounding, comment locations, Undo plans. Pure and tested. |
| `packages/cli` | The collector: reads Claude Code and Cursor hooks, keeps shell and MCP actions from linked folders, redacts secrets. |
| `packages/ui` | The design system: components, tokens, Tailwind recipes, Storybook. |
| `docs/` | Feature design notes and plans. |

### Docs to read for a task

- [`convex/README.md`](../../../convex/README.md): backend layout, the rules every function follows, how to add an
  integration, a notification channel, a claim check or a feature.
- [`docs/claims.md`](../../../docs/claims.md) and [`docs/claims-v1.md`](../../../docs/claims-v1.md): how claims are
  read, grounded and checked.
- [`docs/workflows-plan.md`](../../../docs/workflows-plan.md): the plan for **workflows and templates**, why there is no
  separate Checks feature, and the starter templates.
- [`docs/github-app.md`](../../../docs/github-app.md): least-privilege GitHub access.
- [`docs/self-hosting.md`](../../../docs/self-hosting.md) and [`docs/using-reno.md`](../../../docs/using-reno.md):
  deploying, and how people use the app.
- [`DECISIONS.md`](../../../DECISIONS.md): data, credential and API decisions.
- The reference design is an HTML prototype (`agent-review-final.html`, outside the repo). It shows the intended
  inbox and the workflow canvas. Its Checks page is covered by workflows (see below).

## Key concepts

- **Action:** one thing an agent did (a tool call), captured with its app, type, destination, text and references.
  Shown as a card in the inbox.
- **Needs attention:** the review queue. An action lands there when a write failed, a claim is false, a Sentry error
  came back, or a capture rule says so (`attentionReason` in `packages/core/notifications.ts`).
- **Capture rules:** per category, skip, record, or record and mark Needs attention (Settings → Capture rules).
- **Database changes:** writes to databases outside the machine, from MCP tools and shell commands (`packages/core/database.ts`),
  recorded without database credentials. Reads and local databases never leave the machine. Destructive and production
  changes default to Needs attention. No Undo and no claim checks for databases.
- **Claims and statements:** the server's AI (any provider, `convex/model/ai.ts`) lists the statements in a sent message; Reno keeps only what the text
  supports (`groundStatements`), then runs deterministic checks (`pr.merged`, `pr.ci_passed`, `issue.done`,
  `sentry.quiet`, …). States: checking, true, partly, false, broke_later, cant_tell. A failure is confirmed by a second
  run before it counts.
- **Workflows (version 1 built):** what Reno does when something happens ("when a claim is false, DM me"). A graph of
  steps checked with one zod schema (`packages/core/workflows`), run by `@convex-dev/workflow` (`convex/workflows/`),
  edited on a canvas (`apps/web/src/features/workflows`). They replaced the notification settings. There is **no
  separate Checks feature**: a custom check is a workflow that ends with "Mark item: Needs attention". Capture rules,
  the built-in rules and the claim engine stay as they are. See [`docs/workflows-plan.md`](../../../docs/workflows-plan.md).
- **Workspace:** activity, settings and integrations are scoped to one. Devices link local folders to a workspace.
- **Integrations:** GitHub, Linear, Slack (a bot, plus an optional user token to delete or edit what the agent sent as the person, see docs/slack-as-you.md), Sentry, Vercel and Email (a workspace's own Resend sender for workflow emails), each with a client in `convex/integrations/providers/`
  and an entry in `registry.ts`. Connected with personal tokens today; the GitHub App path is built and shown only
  when its environment variables are set.

## Engineering rules

**Backend** (enforced by `pnpm lint` with `@convex-dev/eslint-plugin`): public functions check access with
`requireUser`/`assertWorkspace`; validators on every argument; server code calls `internal.*`; indexes instead of
filters and bounded reads; no clock in queries; typed `env` from `convex.config.ts`, never `process.env`; network
calls through `integrations/providers` with an explicit retry policy, and **writes never retry**. Functions live in
their domain folder; plain logic in that domain's `lib/`; logic shared across domains in `model/`.

**Frontend:** build UI only from `@reno/ui` components and tokens, in light and dark mode. Lint forbids raw form
controls and `style` attributes in the app, and state or data hooks inside components (keep them in feature hooks).
Match the reference design exactly. Check UI changes visually (a screenshot) before calling them done.

**Copy:** plain words from the person's side ("Connect GitHub", not internals), active voice, specific errors that say
how to fix them. No jargon.

**Libraries:** read the official docs for the installed version before using an API (versions move fast; recent
examples: `@daypicker/react` v10 renamed its package, Convex added typed `env`). Install with the package manager;
don't hand-write configs a CLI generates.

## Running and checking

```sh
pnpm install
pnpm dev                 # local Convex (anonymous) + web app on http://127.0.0.1:5173
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm build:cli
RENO_TEST_CHANNEL=msedge pnpm test:e2e   # end-to-end in Edge, reusing the dev server on 5173
```

- Regenerate Convex types after backend changes: `CONVEX_AGENT_MODE=anonymous node node_modules/convex/bin/main.js codegen`
  (this also pushes to the local deployment).
- Update the collector on this machine after changing `packages/cli`: `pnpm build:cli`, then
  `node packages/cli/dist/cli.mjs repair` (keeps the existing link). Bump `packages/cli/package.json` version.
- CI (GitHub Actions) runs typecheck, lint, unit tests and both builds, not the end-to-end tests; run those locally.
- The dev machine is Windows: shell commands run in Git Bash or PowerShell, and files use CRLF line endings.
- Tests use fixture data (`acme/web`, made-up people). Never put real company, client or people names in code, tests,
  docs or screenshots.

## Working with the owner

- When they ask a question or say "answer first", answer before changing code.
- Be honest: say what you verified and what you didn't, with evidence. Don't claim done before checks pass.
- Plan larger changes, and confirm decisions that change scope or rename things before doing them.
- Commit or push only when asked; branch and open a pull request for feature work, with a clean description.
  **No `Co-Authored-By` trailers**: commits go out in the owner's name only.
- Another agent (Codex) also works in this repo. Fetch before pushing, and check its recent commits so you don't undo
  its work.
- Keep replies short and concrete; the owner reads quickly and often writes in mixed Arabic and English.

## Status and what's next

- Live in the owner's local setup. A hosted release needs a Vercel project and a production Convex deployment.
- **Workflows and templates** version 1 is built with today's integrations (see
  [`docs/workflows-plan.md`](../../../docs/workflows-plan.md)). Next: more integrations, then the later templates,
  webhooks and a dry run.
- Known gaps worth doing: more labeled cases in the claims eval (`evals/claims`, run with `pnpm eval:claims`), a rate limit on the collector's
  ingest endpoint, and retention throughput for large accounts.
