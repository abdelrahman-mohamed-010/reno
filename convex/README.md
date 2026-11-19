# Reno's backend

Reno runs on [Convex](https://convex.dev). This folder follows Convex's own
[best practices](https://docs.convex.dev/understanding/best-practices/) and
[lint rules](https://docs.convex.dev/eslint): public functions are thin, logic lives in plain TypeScript, and every
provider is reached through one client.

## Layout

| Where | What lives there |
| --- | --- |
| `*.ts` at the top | Convex functions, one file per feature. A file's name is its API path: `inbox.ts` → `api.inbox.list`. |
| `model/` | Plain TypeScript: the logic the functions call. No registered functions. |
| `integrations/` | Provider clients (GitHub, Linear, Slack, Sentry, Vercel), the shared HTTP transport, and the provider registry. |
| `schema.ts`, `validators.ts` | Tables, indexes and the validators shared by functions and the schema. |
| `convex.config.ts` | Components, and every environment variable, typed. |
| `http.ts`, `crons.ts`, `auth.ts` | HTTP routes (the collector's ingest), scheduled jobs, and sign-in. |

### Features

| Module | Does |
| --- | --- |
| `capture` | Takes in what the collector sends: pairing devices, ingesting actions and sessions. |
| `inbox`, `sessions` | What the app lists and opens. |
| `claims` | Reads what an agent told people, checks it, records results and posts corrections. |
| `comments` | Loads a comment's text, and fills in a missing link or pull request after capture. |
| `undo` | Reverses what the agent did, always confirmed first. |
| `connections`, `githubApp`, `slackDirectory`, `sentry` | Integrations: connecting, the GitHub App install, Slack pickers, Sentry checks. |
| `notifications` | Sends alerts and summaries, once each, outside quiet hours. |
| `workspaces`, `settings`, `folders`, `devices`, `account`, `app`, `maintenance` | Workspaces, their settings, linked folders and devices, deleting data, server features, retention. |

## Rules every function follows

- **Who's asking comes from the server.** Public functions call `requireUser` and `assertWorkspace` (`model/auth.ts`); a
  user or workspace in the arguments is never trusted on its own.
- **Validators on every argument.** Server code calls `internal.*` functions, never `api.*`.
- **Indexes, not filters.** Queries read through an index and return bounded results (`take`, `paginate`). Large
  deletes work in batches with a scheduled continuation (`model/account.ts`).
- **No clock in queries.** A query that needs the time takes it as an argument.
- **Typed environment.** Variables are declared in `convex.config.ts` and read from `env`, never `process.env`.
- **Network calls go through `integrations/`.** `integrations/http.ts` sets the timeout, refuses redirects and applies
  an explicit retry policy: `readRetry` for reads, `checkRetry` for claim checks, `noRetry` for writes (a timed-out
  write may have landed).
- **When Reno can't be sure, it changes nothing.** Matching a comment, linking a pull request or flagging a claim
  needs exact evidence; otherwise the item says what couldn't be checked.

`pnpm lint` enforces most of this with `@convex-dev/eslint-plugin` and `no-floating-promises`.

## Adding things

**An integration.** Add the provider to `providers` in `packages/core`, write its client in
`integrations/<provider>.ts` on top of `send()`, and give it an entry in `integrations/registry.ts` with a `verify`
that proves a token works. Connecting, the daily connection check and Settings → Integrations pick it up from there.

**A notification channel.** Implement `NotificationChannel` in `model/channels.ts` (send, recognize a rate limit, the
failure message) and point delivery at it in `model/notifications.ts`. Quiet hours, once-per-key delivery, threading
and retries stay the same.

**A claim check.** Add its name to `checkNames` in `packages/core/claims.ts`, describe it in the prompt in
`model/claimReader.ts`, and implement it in `model/claimChecks.ts`, where it returns `holds`, `fails` or `unavailable`
with evidence.

**A feature.** Put its functions in a new top-level file named for the feature and its logic in `model/`. Keep the
handlers short: check access, call the model, return.

## Running it

`pnpm dev` starts a local Convex backend with the web app. `pnpm test` runs the unit and `convex-test` suites;
`pnpm test:e2e` drives the app in a browser. See [docs/self-hosting.md](../docs/self-hosting.md) to deploy.
