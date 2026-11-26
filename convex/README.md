# Reno's backend

Reno runs on [Convex](https://convex.dev). This folder follows Convex's own
[best practices](https://docs.convex.dev/understanding/best-practices/) and
[lint rules](https://docs.convex.dev/eslint): public functions are thin, logic lives in plain TypeScript, and every
provider is reached through one client.

## Layout

The backend is organized by domain. Each domain folder holds its Convex functions, and its plain logic in `lib/`. A
file's path is its API path: `inbox/items.ts` → `api.inbox.items.list`.

| Domain | Functions | Does |
| --- | --- | --- |
| `capture/` | `ingest`, `folders`, `devices` | Takes in what the collector sends: pairing devices, linked folders, actions and sessions. |
| `inbox/` | `items`, `sessions`, `comments`, `commentEdits`, `undo`, `notes`, `snooze`, `views` | What the app lists and opens, loading and editing comment text, reversing what the agent did, the person's notes, snoozes and saved views. |
| `claims/` | `reading`, `checking`, `review` | Reads what an agent told people (AI), checks it against providers, and shows results and corrections. |
| `integrations/` | `connections`, `githubApp`, `slackDirectory`, `sentry` | Connecting providers, the GitHub App install, Slack pickers, Sentry checks. Clients live in `providers/`. |
| `notifications/` | `delivery` | What Reno's messages say (`lib/messages.ts`), rendering them with links, sending each once and replying in an item's thread, through a channel (`lib/channels.ts`). Workflow steps decide what to send and where. |
| `workflows/` | `manage`, `runs`, `dispatch`, `steps`, `engine`, `test`, `builder`, `migration` | What Reno does when something happens. `engine.ts` is the only module that touches `@convex-dev/workflow`, and `builder.ts` the only one that uses the Agent component; see [Workflows](#workflows). |
| `workspaces/` | `manage`, `settings` | Workspaces and their settings. |
| `account/` | `data`, `preferences`, `profile` | Deleting a person's data, their preferences and the name Reno shows for them. |
| `system/` | `config`, `maintenance` | Which optional features this server offers, and retention. |

| Shared | What lives there |
| --- | --- |
| `model/` | Plain TypeScript used across domains: access checks, encryption, settings, sessions, search, and the AI the server uses (`ai.ts`). |
| `integrations/providers/` | The HTTP transport, one client per provider, GitHub App tokens, and the provider registry. |
| `schema.ts`, `validators.ts` | Tables, indexes and the validators shared by functions and the schema. |
| `convex.config.ts` | Components (workpool, rate limiter, action retrier, workflow, agent), and every environment variable, typed. |
| `http.ts`, `crons.ts`, `auth.ts`, `auth.config.ts` | HTTP routes, scheduled jobs and sign-in. Convex requires these at the top level. |

## Rules every function follows

- **Who's asking comes from the server.** Public functions call `requireUser` and `assertWorkspace` (`model/auth.ts`); a
  user or workspace in the arguments is never trusted on its own.
- **Validators on every argument.** Server code calls `internal.*` functions, never `api.*`.
- **Indexes, not filters.** Queries read through an index and return bounded results (`take`, `paginate`). Large
  deletes work in batches with a scheduled continuation (`model/account.ts`).
- **No clock in queries.** A query that needs the time takes it as an argument.
- **Typed environment.** Variables are declared in `convex.config.ts` and read from `env`, never `process.env`.
- **Network calls go through `integrations/providers/`.** `providers/http.ts` sets the timeout, refuses redirects and applies
  an explicit retry policy: `readRetry` for reads, `checkRetry` for claim checks, `noRetry` for writes (a timed-out
  write may have landed).
- **When Reno can't be sure, it changes nothing.** Matching a comment, linking a pull request or flagging a claim
  needs exact evidence; otherwise the item says what couldn't be checked.

`pnpm lint` enforces most of this with `@convex-dev/eslint-plugin` and `no-floating-promises`.

## Adding things

**An integration.** Add the provider to `providers` in `packages/core`, write its client in
`integrations/providers/<provider>.ts` on top of `send()`, and give it an entry in `integrations/providers/registry.ts` with a `verify`
that proves a token works. Connecting, the daily connection check and Settings → Integrations pick it up from there.

**A message channel.** Add it to `notifications/lib/channels.ts` (send, recognize a rate limit, the failure message) and a
workflow step for it (see below). Once-per-key delivery (`notifications/delivery.ts`), quiet hours and rate-limit retries
come from the step's runner.

**A workflow step or trigger.** Declare it in `packages/core/workflows/nodes.ts` (its zod settings, outputs, what it needs
and whether it changes things outside Reno), add what it must have before a workflow can be turned on to
`packages/core/workflows/check.ts`, run it in `workflows/lib/steps/` (`database.ts` for Reno's own data, `flow.ts` for steps that steer the run,
the others for provider calls), and give it an editor entry in `apps/web/src/features/workflows/nodes/`. A trigger also names its
`event`; the domain that sees the event calls `queueWorkflowEvent` (`workflows/lib/events.ts`).

**A claim check.** Add its name to `checkNames` in `packages/core/claims.ts`, describe it in the prompt in
`claims/lib/reader.ts`, accept its arguments in `groundStatements` only when the message itself contains them, and
implement it in `claims/lib/checks.ts`, where it returns `holds`, `fails` or `unavailable` with evidence. A check that
can't be sure (a term not found in code, a post Reno didn't see) returns `unavailable`, never `fails`.

**A feature.** Put its functions in its domain folder (or a new one) and its logic in that domain's `lib/`; logic several domains share goes in `model/`. Keep the
handlers short: check access, call the model, return.

## Workflows

A workflow is a graph saved as JSON (`workflows.definition`), checked on every save with the zod schema in
`packages/core/workflows` that the editor and the runner also use.

- **Events.** Capture, claim checks and Sentry checks call `queueWorkflowEvent` (`workflows/lib/events.ts`) in their own
  mutation. It schedules `workflows/dispatch.dispatch` only when the workspace has a turned-on workflow for that event,
  so a workflow can never slow down or break capture. A schedule keeps one job per workflow (`lib/schedule.ts`).
- **Runs.** `lib/dispatch.ts` starts a run per matching workflow, **once per event key** (`workflowRuns.by_workflow_event`),
  rate-limited per workflow. The run stores a copy of the definition it started with, so editing a workflow never
  changes a run that is waiting.
- **The engine.** One generic workflow (`engine.ts`, `@convex-dev/workflow` 0.5) loads that copy and runs it with
  `lib/runner.ts`: the steps reachable from the trigger, each at most once, in a deterministic order, following the
  outputs each step took. Waits, and the gaps a step asks for (quiet hours, a cancel window, CI still running), are
  durable sleeps that survive restarts and deploys; a step that waits is set aside while other branches go on. "Ask me
  first" waits on an engine event: `runs.answer`, or `steps.expireApproval` at its deadline, sends it (`engine.sendAnswer`). Provider steps are never retried by the engine: reads retry inside
  their client, and writes never retry.
- **Safety.** Steps that delete, close or post (`lib/steps/changes.ts`) run only on claims the claim engine confirmed
  false, only after the person opted in or approved it through "Ask me first", after a cancel window with Cancel (each
  waiting change is its own entry in `workflowRuns.waiting`), after checking everything again (the claim itself at the
  provider too: one that holds now resolves and is left alone, and one Reno can't check is left alone), never on a claim
  that resolved, at most 5 an hour per workspace, and are listed in the run history with a way to reverse them where the
  provider allows. Undo, from a workflow or the inbox, looks first (`inbox/lib/undo.ts`): "not found" counts as deleted
  only while the connection still sees the repository or issue, a comment someone edited since is left in place, and one
  Undo runs at a time per item (`actions.undoLease`).
  Events a workflow causes (its re-check of a claim) start no workflows. Marking an item reviewed never hides a problem
  Reno or the person's rules found.
- **History.** The run history reads the engine's step journal (`lib/history.ts`). Runs, and the engine's copy of
  them, are removed 15 days after they start. `runs.search` lists every run in a workspace for the Runs page, by
  workflow and date range on an index, newest first.
- **Only once per….** `lib/steps/flow.ts` keeps when a step last let a run through in `workflowMarks`, per workflow,
  step and key (the repository, app or item); marks older than 14 days are removed.
- **Settings.** Workflow settings (`workspaces/settings.updateWorkflows`): `workflowsPaused` makes `dispatchEvent`
  start nothing, `workflowChangesOff` makes `readyToChange` skip every undo and correction, and `workflowSlack` is the
  default Slack destination that templates and new Slack steps start with.
- **Dry runs.** `test.run` runs a workflow's logic on a recent event with the real step code (`lib/steps`), but with
  every write replaced by a preview: nothing is sent, marked, changed or saved. Waits are skipped and Ask me first
  takes the answer the person picked. Rate-limited to 60 an hour per workspace.
- **Building with AI.** `builder.ts` uses the Convex Agent component with the server's AI (`model/ai.ts`). Its tools only edit a draft in
  `workflowBuilds` through `applyDraftOp` (`packages/core/workflows/draft.ts`), and every tool call carries the
  message's generation so a stopped reply can't change anything. Design and edge cases:
  [docs/workflows-ai-builder.md](../docs/workflows-ai-builder.md).
- **Migration.** A workspace's old notification settings become workflows in the same transaction that clears them
  (`lib/migration.ts`): before its first event after the upgrade, when Slack is reconnected or disconnected, when the
  Workflows page opens, or all at once with `npx convex run workflows/migration:migrateAll`.

## Running it

`pnpm dev` starts a local Convex backend with the web app. `pnpm test` runs the unit and `convex-test` suites;
`pnpm test:e2e` drives the app in a browser. See [docs/self-hosting.md](../docs/self-hosting.md) to deploy.
