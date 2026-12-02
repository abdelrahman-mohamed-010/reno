# GitHub App integration — design

Replaces "paste a personal token" as the recommended way to connect GitHub. The token option stays as an advanced fallback (self-hosting without an app, quick local use), with a warning when the token can do more than Reno needs.

Sources: GitHub's docs on [JWTs](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app), [installation tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app), [the setup URL](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/about-the-setup-url), [user access tokens](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-user-access-token-for-a-github-app), [installations API](https://docs.github.com/en/rest/apps/installations), [permissions per endpoint](https://docs.github.com/en/rest/authentication/permissions-required-for-github-apps), [registration by URL](https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-using-url-parameters).

## Why

| Personal token (today) | GitHub App |
|---|---|
| Whatever access the user gave it, often write on every repo | Exactly the permissions below, only on the repos the org chose |
| Never expires | Tokens live 1 hour and are minted per use |
| Acts as the user | Acts as the app (`reno[bot]`) |
| Tied to one person | Belongs to the org's installation |
| Org repos need the user to fix the token | The org installs once |

## Permissions

The app is registered with the smallest set that covers every call Reno makes:

| Permission | Level | Used for |
|---|---|---|
| Metadata | read | Required by GitHub |
| Pull requests | **write** | Read PRs, reviews, files, commits and review comments. Write only for Undo (close a PR, delete a review comment) and Post correction |
| Issues | **write** | Read issues and issue comments. Write only for Undo (delete a comment, reopen an issue the agent closed) and Post correction |
| Checks | read | CI results |
| Commit statuses | read | CI results |

No contents, no webhooks, no admin, nothing else.

**Each token asks for less than the app has.** Installation tokens accept a `permissions` field that narrows them:

- Claim checks, loading comments, finding comments: `{ metadata: read, pull_requests: read, issues: read, checks: read, statuses: read }`
- Undo and Post correction: `{ metadata: read, pull_requests: write, issues: write }`

So a bug in a check can never write anything: its token can't.

## Install flow

GitHub doesn't document that a `state` on the install link comes back, and says the `installation_id` it sends to the setup URL can be spoofed. So an installation is **proven** before it is saved:

1. **Start** (Integrations → GitHub → *Install the GitHub App*): Reno records an install intent (user, workspace, 30 minutes) and opens `https://github.com/apps/<slug>/installations/new`. The user picks the org and repos on GitHub.
2. **Setup URL** (`/integrations/github/setup?installation_id=…`, a signed-in Reno page): Reno ties the claimed installation to the intent and sends the user to GitHub sign-in (`/login/oauth/authorize`) with a fresh random `state` and a PKCE challenge.
3. **Callback** (`/integrations/github/callback?code&state`): Reno checks the state belongs to this signed-in user and hasn't expired, exchanges the code (with the PKCE verifier), and lists **the user's own installations** of the app (`GET /user/installations`). Only if the claimed installation is in that list does Reno save it. The user token is used for this one check and thrown away.
4. Reno reads the installation with the app's JWT (account, repository selection, granted permissions) and saves it to the workspace.

A workspace can hold several installations (a personal account and an org). For a call about `owner/repo`, Reno asks GitHub which installation covers that repo (`GET /repos/{owner}/{repo}/installation`) and uses it only if it's one of the workspace's.

## Credentials

- App settings come from server environment variables: `RENO_GITHUB_APP_ID`, `RENO_GITHUB_APP_CLIENT_ID`, `RENO_GITHUB_APP_CLIENT_SECRET`, `RENO_GITHUB_APP_PRIVATE_KEY`, `RENO_GITHUB_APP_SLUG`. Without them the app option is hidden and the token option is shown, as today.
- The JWT is RS256, `iat` 60 s in the past, `exp` 9 minutes ahead, `iss` = client ID. GitHub's private key is PKCS#1 PEM; Reno converts it to PKCS#8 for Web Crypto.
- Nothing long-lived is stored: no user token, no installation token. Installation IDs and accounts are not secrets.

## Personal token fallback

- Stays under "Use a personal access token instead".
- On connect, Reno reads the token's scopes (`X-OAuth-Scopes` on `GET /user`). If it can write to repositories (`repo`, `public_repo`, `workflow`, `write:*`, `admin:*`, `delete_repo`), the integration shows: *"This token can change every repository it can reach. Reno only reads, plus write for Undo. Install the GitHub App instead."* Fine-grained tokens don't report scopes; Reno says it can't see their permissions.

## Health

The daily connection check uses the app JWT to read each installation. A removed installation (404) marks the integration "The GitHub App was uninstalled from <account>".

## Register the app (owner or self-hoster)

A pre-filled link registers the app with the exact permissions and URLs above (`https://github.com/settings/apps/new?…` or the organization variant). The person then generates a private key and sets the five environment variables. `pnpm github-app:link` prints the link for a given Reno URL.

## Out of scope

- Webhooks (not needed: Reno asks GitHub when it checks).
- Slack and Linear OAuth (next, same pattern).
- Moving existing personal tokens automatically.
