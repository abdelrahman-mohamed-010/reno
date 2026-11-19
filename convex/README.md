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
| `inbox/` | `items`, `sessions`, `comments`, `commentEdits`, `undo` | What the app lists and opens, loading and editing comment text, and reversing what the agent did. |
| `claims/` | `reading`, `checking`, `review` | Reads what an agent told people (AI), checks it against providers, and shows results and corrections. |
| `integrations/` | `connections`, `githubApp`, `slackDirectory`, `sentry` | Connecting providers, the GitHub App install, Slack pickers, Sentry checks. Clients live in `providers/`. |
| `notifications/` | `delivery` | Sends alerts and summaries, once each, outside quiet hours, through a channel (`lib/channels.ts`). |
| `workspaces/` | `manage`, `settings` | Workspaces and their settings. |
| `account/` | `data` | Deleting a person's data. |
| `system/` | `config`, `maintenance` | Which optional features this server offers, and retention. |

| Shared | What lives there |
| --- | --- |
| `model/` | Plain TypeScript used across domains: access checks, encryption, settings, sessions, search. |
| `integrations/providers/` | The HTTP transport, one client per provider, GitHub App tokens, and the provider registry. |
| `schema.ts`, `validators.ts` | Tables, indexes and the validators shared by functions and the schema. |
| `convex.config.ts` | Components, and every environment variable, typed. |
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

**A notification channel.** Implement `NotificationChannel` in `notifications/lib/channels.ts` (send, recognize a rate limit, the
failure message) and point delivery at it in `notifications/lib/deliver.ts`. Quiet hours, once-per-key delivery, threading
and retries stay the same.

**A claim check.** Add its name to `checkNames` in `packages/core/claims.ts`, describe it in the prompt in
`claims/lib/reader.ts`, and implement it in `claims/lib/checks.ts`, where it returns `holds`, `fails` or `unavailable`
with evidence.

**A feature.** Put its functions in its domain folder (or a new one) and its logic in that domain's `lib/`; logic several domains share goes in `model/`. Keep the
handlers short: check access, call the model, return.

## Running it

`pnpm dev` starts a local Convex backend with the web app. `pnpm test` runs the unit and `convex-test` suites;
`pnpm test:e2e` drives the app in a browser. See [docs/self-hosting.md](../docs/self-hosting.md) to deploy.
