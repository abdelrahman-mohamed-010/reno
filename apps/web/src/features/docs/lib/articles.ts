import { integrationProviders, type IntegrationProvider } from '@reno/core';
import { routes, settingsRoutes } from '@/lib/routing';

type DocContent = {
  title: string;
  summary: string;
  sections: { heading: string; body: string }[];
  action: { label: string; path: string };
};

export type DocArticle = DocContent & { slug: string; navTitle?: string; provider?: IntegrationProvider };

const basics: DocArticle[] = [
  {
    slug: 'link-agents', title: 'Link Claude Code, Cursor or Codex CLI', navTitle: 'Link agents',
    summary: 'Set up the collector on a device and capture activity from your project folders.',
    sections: [
      { heading: 'Set up a device', body: 'Open **Link agents** in Reno and copy the setup command. Run it in a terminal with Node.js 22.18 or later. The same setup adds hooks for every agent it finds: Claude Code, Cursor and Codex CLI. Cursor and Codex CLI are tested less than Claude Code, so Reno may miss some of their actions. To update a device, run the setup command on it again; Link agents says when one needs it.' },
      { heading: 'Approve the hooks in Codex CLI', body: 'Codex CLI runs a new hook only after you approve it. After setup, run `/hooks` in Codex CLI once and approve Reno’s hooks. Updating the collector later doesn’t ask again.' },
      { heading: 'Start capturing activity', body: 'On **Link agents**, choose **Link a folder**, pick the device and enter the full project folder path. Then start or resume an agent session in that folder. **Check that it works** shows each agent’s last action as soon as it records one.' },
    ],
    action: { label: 'Open Link agents', path: routes.onboarding },
  },
  {
    slug: 'workspaces', title: 'Workspaces and folders', summary: 'Keep project activity and service connections organized by workspace.',
    sections: [
      { heading: 'Organize by team or project', body: 'Use the workspace picker to create a workspace. Each workspace has its own activity, integrations, and capture rules.' },
      { heading: 'Link a parent folder', body: 'In **Settings → Devices**, link a project folder or its parent. A linked parent covers its subfolders. If paths overlap, Reno uses the most specific linked folder.' },
    ],
    action: { label: 'Open Devices settings', path: settingsRoutes.devices },
  },
  {
    slug: 'review-activity', title: 'Review agent activity', summary: 'Review captured actions, check evidence, and decide what gets recorded.',
    sections: [
      { heading: 'Open Needs attention', body: 'Start with **Needs attention** to review failed actions, contradicted claims, and actions flagged by capture rules. Open **All actions** for the workspace’s complete recorded history.' },
      { heading: 'Follow the evidence', body: 'Claim checks show what Reno could verify against your connected tools. From an action’s menu, choose **Copy prompt** to bring the captured action, checks, and source links back to your agent.' },
      { heading: 'Choose what appears', body: 'In **Settings → Capture and claims**, choose which types of action to skip, record, or put in **Needs attention**. Changes apply to new actions.' },
    ],
    action: { label: 'Open Needs attention', path: routes.inbox },
  },
  {
    slug: 'workflows', title: 'Workflows', summary: 'Decide what Reno does when something happens: tell you, check again, or fix a wrong claim.',
    sections: [
      { heading: 'How a workflow works', body: 'A workflow starts with a trigger, such as **Claim didn’t match**, **A write failed**, **Session ended** or a **Schedule**, then runs its steps in order. Steps send a Slack message or an email, mark the item in **Needs attention**, check CI, a pull request or a branch, count Sentry events, or check the claim again. **If**, **Filter**, **Wait**, **Ask me first** and **Only once per…** decide when the next steps run.' },
      { heading: 'Start from a template', body: 'Open **Templates** for ready-made workflows, such as **Ping me when a claim didn’t match** or **Daily digest**. Each one starts with safe settings. Change it on the canvas, use **Dry run** to see what it would do with a recent event, then turn it on.' },
      { heading: 'Describe it instead', body: 'In the editor, **Ask Reno** builds a draft from what you describe. Review it on the canvas, then apply or discard it. Ask Reno can’t save a workflow or turn it on for you.' },
      { heading: 'Changes stay safe', body: 'Steps that undo the agent’s action or post a correction run only on claims Reno confirmed are false, after your opt-in or approval and a cancel window. Reno checks again right before acting, makes at most 5 such changes an hour, and never retries one. Pause every workflow, or switch changes off, in **Settings → Automation**.' },
      { heading: 'See what ran', body: 'Open **Runs** for each time a workflow ran: what it was about, how it went, and what it did.' },
    ],
    action: { label: 'Open Workflows', path: routes.workflows },
  },
  {
    slug: 'databases', title: 'Database changes', navTitle: 'Databases', summary: 'See what agents change in databases outside your machine.',
    sections: [
      { heading: 'What Reno records', body: 'When an agent changes a database that isn’t on your machine, Reno records the statement. It sees MCP tools for Supabase, Neon, PlanetScale, MongoDB, Redis, Prisma, PostgreSQL and MySQL, and the commands `psql`, `mysql`, `mongosh`, `redis-cli`, `prisma migrate deploy`, `supabase db push`, `neonctl`, `pscale` and Rails migrations in production. Reno never needs your database credentials.' },
      { heading: 'What Reno skips', body: 'Reads, and databases on your machine: `localhost`, Docker services, SQLite and development commands such as `prisma migrate dev`. A PostgreSQL, MySQL, MongoDB or Redis MCP server doesn’t say where it points, so Reno keeps only its schema and destructive changes, without an alert.' },
      { heading: 'What needs attention', body: 'Deleting every row, dropping a table or column, emptying a table, resetting a database or deleting a branch puts the action in **Needs attention**. So does any change Reno can tell is on production. Change this in **Settings → Capture and claims → Databases**. Database changes can’t be undone from Reno.' },
    ],
    action: { label: 'Open Capture and claims', path: settingsRoutes.rules },
  },
];

const integrationAction = { label: 'Open Integrations', path: settingsRoutes.integrations };

const integrations: Record<IntegrationProvider, Omit<DocContent, 'action'>> = {
  github: {
    title: 'GitHub', summary: 'Connect repositories for pull request checks, CI evidence, and comment review.',
    sections: [
      { heading: 'Connect the Reno GitHub App', body: 'Open **Settings → Integrations → GitHub** and choose **Install the GitHub App** when it’s available. On GitHub, pick the account or organization and select the repositories you want Reno to access.' },
      { heading: 'Use a personal token', body: '[Create a fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new). Set **Resource owner** to the account or organization that owns the repositories, then select those repositories. If your organization requires approval, wait for the token to be approved.' },
      { heading: 'Repository permissions', body: 'Give the token **Read** access to Pull requests, Checks, Commit statuses, and Issues for verification. For Undo and Post correction, grant write access to Issues and Pull requests on the repositories you select. Paste the token in **Personal access token** in the GitHub connection.' },
    ],
  },
  slack: {
    title: 'Slack', summary: 'Connect a Slack bot for alerts and digests, and optionally your own Slack account to delete or edit what the agent sent as you.',
    sections: [
      { heading: 'Get a bot token', body: 'In the [Slack App Dashboard](https://api.slack.com/apps), create an app called Reno in your Slack workspace. Open **OAuth & Permissions → Bot Token Scopes**, add the permissions below, and install the app. If Slack asks for approval, request it from your workspace admin.' },
      { heading: 'Permissions by destination', body: 'All destinations use `chat:write`.\n\n- **Direct messages** use `users:read` and `im:write`. Add `users:read.email` for **Send to me**.\n- **Public channels** use `channels:read`. **Private channels** use `groups:read`. Invite the Slack app to the destination channel.\n\nReinstall the app if you change its scopes after installation.' },
      { heading: 'Connect in Reno', body: 'Copy the **Bot token** that starts with `xoxb-`. Paste it into **Slack access token** in **Settings → Integrations → Slack**. Then choose where messages go: a default DM or channel in **Settings → Automation**, or one in a workflow’s Slack step. **Templates** has ready-made Slack alerts.' },
      { heading: 'Let Reno act as you (optional)', body: 'The agent sends Slack messages as you, and Slack only lets the account that sent a message delete or edit it. To undo or fix those messages from Reno, add your own Slack account:\n\n1. In the same Slack app, open **OAuth & Permissions → User Token Scopes** and add `chat:write`. To edit messages too, add the history scope for each kind of conversation: `channels:history` (public channels), `groups:history` (private channels), `im:history` (DMs) and `mpim:history` (group DMs).\n2. Reinstall the app and copy the **User OAuth Token** that starts with `xoxp-`. Leave token rotation off: rotating tokens expire every 12 hours.\n3. Paste it into **Your Slack account** in **Settings → Integrations → Slack**.\n\nThis token can post as you anywhere you can post. Reno only uses it to delete, edit or reply to a message it recorded the agent sending, after you confirm or a workflow you opted in does. Your workspace’s rules still apply: if members can’t delete messages, or editing has a time limit, Reno says so. Corrections are posted as you; switch that off to post them from the Reno app.' },
    ],
  },
  linear: {
    title: 'Linear', summary: 'Connect Linear to verify issue status and review comments.',
    sections: [
      { heading: 'Create a personal API key', body: 'In Linear, open **Settings → Account → Security & Access → Personal API keys** and create a key named Reno. If the option is unavailable, a workspace admin can check the member API key settings. See [Linear’s API key guide](https://linear.app/docs/api-and-webhooks#api-keys).' },
      { heading: 'Choose access in Linear', body: 'Allow **Read** and select the teams Reno should check. Add **Create comments** for posting corrections or **Write** for Undo. Copy the key into **Linear API key** in **Settings → Integrations → Linear**.' },
    ],
  },
  vercel: {
    title: 'Vercel', summary: 'Connect a Vercel project using its team and project details.',
    sections: [
      { heading: 'Create an access token', body: 'Go to [Vercel Tokens](https://vercel.com/account/settings/tokens). Create a token with an expiration and scope it to the team that owns your project. Paste it into **Vercel access token** in **Settings → Integrations → Vercel**.' },
      { heading: 'Find the project and team', body: 'Use the project name shown in the dashboard or copy **Project ID** from the project’s **Settings → General**. If the token defaults to a different team, copy **Team ID** from the project’s team under **Settings → General**.' },
    ],
  },
  sentry: {
    title: 'Sentry', summary: 'Check whether a resolved issue received new events.',
    sections: [
      { heading: 'Create a personal token', body: 'Open [Sentry Personal Tokens](https://sentry.io/settings/account/api/auth-tokens/) and create a token with **Issues & Events → Read** (`event:read`). Use an account with access to the projects you want Reno to check. To also undo an agent’s resolve (mark the issue unresolved again from the inbox), choose **Issues & Events → Write** (`event:write`) instead.' },
      { heading: 'Find your organization slug', body: 'Open an issue in your organization and look at the address. If it starts with `acme-team.sentry.io`, enter `acme-team` as the slug.' },
      { heading: 'Connect in Reno', body: 'In **Settings → Integrations → Sentry**, enter the token and organization slug. Select the data region for that Sentry organization, **United States** or **European Union**.' },
    ],
  },
  email: {
    title: 'Email', summary: 'Send workflow emails from your own address, through your Resend account.',
    sections: [
      { heading: 'When you need it', body: 'Workflow **Send an email** steps email you at your Reno account’s address. If this Reno server has a sender set up, emails come from it until you connect your own. Without either, connect Email to use email steps.' },
      { heading: 'Verify a domain in Resend', body: 'In [Resend Domains](https://resend.com/domains), add the domain you want to send from and add the DNS records Resend shows. Wait until the domain shows as verified.' },
      { heading: 'Create an API key', body: 'In [Resend API Keys](https://resend.com/api-keys), create a key named Reno. **Sending access** is enough, and you can limit it to the domain you verified.' },
      { heading: 'Connect in Reno', body: 'In **Settings → Integrations → Email**, paste the key and enter the sender, such as `Reno <reno@acme.dev>`. Reno sends you a test email to check the domain, then saves the connection. Each workspace has its own sender.' },
    ],
  },
};

export const docGroups = [
  { title: 'Using Reno', articles: basics },
  { title: 'Integrations', articles: integrationProviders.map((provider): DocArticle => ({ slug: provider, provider, action: integrationAction, ...integrations[provider] })) },
];
