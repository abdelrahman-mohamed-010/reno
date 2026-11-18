# Contributing to Reno

Thanks for helping. Bug reports, fixes, new integrations and better docs are all welcome.

## Before you start

- **Bugs:** [open a bug report](https://github.com/abdelrahman-mohamed-010/reno/issues/new?template=bug_report.yml). Search existing issues first.
- **Features and larger changes:** open an issue to agree on the approach before you write code, so your time isn't wasted.
- **Security problems:** don't open an issue. See [SECURITY.md](SECURITY.md).

Small fixes, such as typos, clear bugs and test gaps, can go straight to a pull request.

## Set up

You need Node.js 22.18 or newer and pnpm 10.

```sh
pnpm install
pnpm dev
```

`pnpm dev` starts a local Convex backend and the web app at http://127.0.0.1:5173, and creates the local secrets for you. You don't need a Convex account. To capture real agent actions, choose **Link agents** in the app and run the setup command it shows.

## Checks

Run these before you open a pull request. CI runs the same ones.

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm build:cli
```

The browser tests (`pnpm test:e2e`) need `pnpm exec playwright install chromium`, or `RENO_TEST_CHANNEL=msedge` to use an installed Edge.

## How the code is organised

| Folder | What lives there |
| --- | --- |
| `apps/web` | The web app (React, Vite). Screens and their logic are in `src/features`. |
| `convex` | The backend: schema, queries, mutations, actions and HTTP endpoints. |
| `packages/core` | Logic shared by the server, web app and collector. Pure and fully tested. |
| `packages/cli` | The collector that runs on a developer's machine and reads agent hooks. |
| `packages/ui` | Reno's design system. App screens use only these components and tokens. |
| `docs` | Design notes for larger features. |

### Inside the web app

- `apps/web/src/routes` defines workspace routes and guards. The persistent shell is in `features/app-shell`.
- `apps/web/src/features` owns screens, request hooks, and feature logic. Import another feature through its `index.ts`.
- `apps/web/src/lib`, `hooks`, and `components` hold shared application code.
- `packages/ui` provides Radix-backed primitives, composed UI, and Tailwind design tokens. App screens use the `@reno/ui` entry point.
- Convex owns live workspace and inbox data. TanStack Query manages one-off requests and Slack directory pagination. Local hook state holds UI drafts and selections.

## What we look for in a pull request

- **One change per pull request**, with a description of what changed and why.
- **Tests** for new logic, especially anything that decides what Reno tells people. A wrong "verified" is worse than "can't tell".
- **No false alarms.** When Reno can't be sure, it says so plainly instead of guessing.
- **Least privilege.** New integrations ask for read access first. Writes are only for actions the user confirms.
- **The design system.** UI uses `@reno/ui` components and tokens, in light and dark mode.
- **Commit messages** follow [Conventional Commits](https://www.conventionalcommits.org), for example `fix: …` or `feat: …`.

## License

Reno is licensed under [AGPL-3.0](LICENSE), and the collector (`packages/cli`) under MIT. By contributing, you agree that your contribution is licensed the same way.

Everyone taking part follows our [Code of Conduct](CODE_OF_CONDUCT.md).
