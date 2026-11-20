# Run your own Reno

Reno is two parts: a **Convex backend** (database, functions, sign-in) and a **static web app**. You can host both yourself, with your own keys, on free tiers. Setup takes about 10 minutes.

You need a [Convex](https://convex.dev) account and a [Vercel](https://vercel.com) account. Any static host works for the web app; Vercel is the shortest path.

Your collector pairs with the Convex backend you configure. Its captured activity and stored integration credentials live in that deployment. Self-hosting does not grant the Reno maintainers access. See the [data and permissions overview](../SECURITY.md#where-your-data-goes) for details about optional service calls.

## 1. Create the Convex project

1. In the [Convex dashboard](https://dashboard.convex.dev), create a project (for example `reno`).
2. Open the project's **Production** deployment, go to **Settings → URL & Deploy Key**, and generate a **production deploy key**. Copy it; it starts with `prod:`.

## 2. Deploy

Click **Deploy** below, or import your fork into Vercel yourself. When Vercel asks for `CONVEX_DEPLOY_KEY`, paste the key from step 1.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno&env=CONVEX_DEPLOY_KEY&envDescription=Production%20deploy%20key%20from%20your%20Convex%20project&envLink=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno%2Fblob%2Fmain%2Fdocs%2Fself-hosting.md&project-name=reno&repository-name=reno)

The build runs `pnpm deploy:convex` (see [`vercel.json`](../vercel.json)), which:

1. **Creates the secrets Reno needs, the first time only:** the sign-in signing keys (`JWT_PRIVATE_KEY`, `JWKS`), the key that encrypts integration tokens (`RENO_ENCRYPTION_KEY`), and `SITE_URL` set to your Vercel production domain. A secret that's already set is never replaced.
2. **Deploys the backend** to your Convex deployment with `npx convex deploy`.
3. **Builds the web app** pointed at that deployment.

When it finishes, open your Vercel URL and create an account. Anyone who can reach the URL can create an account too; each account sees only its own workspaces and data.

> **Keep `RENO_ENCRYPTION_KEY` safe and unchanged.** It's on your Convex deployment (**Settings → Environment Variables**). If it changes, Reno can't read stored integration tokens, and everyone has to reconnect them. Back it up somewhere private.

### Without Vercel

From a clone, on any machine or CI:

```sh
pnpm install
CONVEX_DEPLOY_KEY='prod:…' RENO_SITE_URL='https://reno.example.com' pnpm deploy:convex
```

Then serve `apps/web/dist` from any static host, with every unknown path falling back to `index.html`.

To use the [open-source Convex backend](https://github.com/get-convex/convex-backend) instead of Convex Cloud, set `CONVEX_SELF_HOSTED_URL` and `CONVEX_SELF_HOSTED_ADMIN_KEY` in place of `CONVEX_DEPLOY_KEY`.

### A custom domain

Add the domain in Vercel, set `RENO_SITE_URL=https://your-domain` in the Vercel project's environment variables, and redeploy. Reno updates `SITE_URL` on Convex to match.

### Preview deployments

Vercel preview builds deploy to Convex preview deployments when you add a **preview deploy key** (Convex: **Settings → URL & Deploy Key → Preview**) as `CONVEX_DEPLOY_KEY` in Vercel's **Preview** environment. Preview deployments are new each time, so put the secrets they need in the Convex project's **default environment variables** for previews.

## 3. Add your own keys (optional features)

The core app can run without these keys. You can sign up with email and password, link agents, and review actions. Set any keys you need on Convex under **Settings → Environment Variables**, or run `npx convex env set NAME` and enter the value when prompted.

| Feature | Variables | Where to get them |
| --- | --- | --- |
| **Claim checks**: sends captured text and relevant context to Claude or Gemini to list its claims, then checks them against your connected services | `ANTHROPIC_API_KEY` (recommended) or `GOOGLE_GENERATIVE_AI_API_KEY` | [Claude Console](https://console.anthropic.com/settings/keys) or [Google AI Studio](https://aistudio.google.com/apikey). With an Anthropic key, claims are read by `claude-haiku-5-5`. Optional: `RENO_CLAIMS_MODEL` (any `claude-*` or `gemini-*` model), `RENO_GEMINI_MODEL` (default `gemini-3.1-flash-lite`), `RENO_AI_MONTHLY_CALLS` (per-account monthly limit, default 1000; one call per message read). |
| **Ask Reno** (builds workflows): sends the person's description and the workflow's steps to Gemini, which builds a draft they review | The same `GOOGLE_GENERATIVE_AI_API_KEY` | Optional: `RENO_BUILDER_MODEL` (defaults to `RENO_GEMINI_MODEL`). Each message counts as one call toward `RENO_AI_MONTHLY_CALLS`. See [workflows-ai-builder.md](workflows-ai-builder.md). |
| **Email**: codes that verify sign-ups and reset passwords, and the default sender for workflow emails | `AUTH_RESEND_KEY`, `RENO_AUTH_FROM` | A [Resend](https://resend.com) API key, and a sender on a domain you verified there, for example `Reno <auth@your-domain>`. |
| **Sign in with GitHub** | `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET` | A [GitHub OAuth app](https://github.com/settings/applications/new) with the callback URL `https://<your-convex-site-url>/api/auth/callback/github`. Your Convex site URL is on the deployment's **Settings → URL & Deploy Key** page and ends in `.convex.site`. |
| **GitHub with least privilege**: a GitHub App instead of personal tokens | `RENO_GITHUB_APP_ID`, `RENO_GITHUB_APP_CLIENT_ID`, `RENO_GITHUB_APP_CLIENT_SECRET`, `RENO_GITHUB_APP_SLUG`, `RENO_GITHUB_APP_PRIVATE_KEY` | From a clone, with `CONVEX_DEPLOY_KEY` set in your terminal, run `pnpm github-app:create https://your-domain` and click **Create GitHub App**. It sets all five on that deployment. See [github-app.md](github-app.md). |

**Integrations** (GitHub, Linear, Slack, Sentry, Vercel and Email) aren't server settings. Each person connects their own in **Settings → Integrations** with their own token, and Reno shows exactly which permissions each token needs. Tokens are encrypted with `RENO_ENCRYPTION_KEY`. A workspace that connects Email sends its workflow emails from its own Resend account and sender; without it, they come from the server's sender above.

## 4. Link your agents

In your Reno, choose **Link agents** and run the setup command it shows on each machine where you use Claude Code or Cursor. The collector is served by your own deployment, and it sends actions only to your deployment.

## Updating

Pull the latest `main` into your fork. Vercel redeploys, and `pnpm deploy:convex` pushes the new backend and leaves your secrets as they are. On each machine, run the setup command from **Link agents** again to update the collector.

## Something went wrong?

| Message | What to do |
| --- | --- |
| `Set CONVEX_DEPLOY_KEY` | Add the deploy key to the Vercel project's environment variables and redeploy. |
| `JWKS is set on Convex but JWT_PRIVATE_KEY isn't` | The signing keys are a pair. Delete both on Convex and redeploy to create a new pair. Everyone will need to sign in again. |
| Sign-in links or Slack alerts point to the wrong address | Set `RENO_SITE_URL` in Vercel and redeploy, or set `SITE_URL` on Convex directly. |

Still stuck? [Open an issue](https://github.com/abdelrahman-mohamed-010/reno/issues/new?template=bug_report.yml).
