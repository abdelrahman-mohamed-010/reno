import { providers, type Provider } from '@reno/core';
import { routes, settingsRoutes } from '@/lib/routing';

type DocContent = {
  title: string;
  summary: string;
  sections: { heading: string; body: string }[];
  action: { label: string; path: string };
};

export type DocArticle = DocContent & { slug: string; navTitle?: string; provider?: Provider };

const basics: DocArticle[] = [
  {
    slug: 'link-agents', title: 'Link Claude Code or Cursor', navTitle: 'Link agents',
    summary: 'Set up the collector on a device and capture activity from your project folders.',
    sections: [
      { heading: 'Set up a device', body: 'Open **Link agents** in Reno and copy the setup command. Run it in a terminal with Node.js 22.18 or later. The same setup adds hooks for Claude Code and Cursor when their profiles are available. Cursor support is in beta: it is tested less than Claude Code, so Reno may miss some of Cursor’s actions.' },
      { heading: 'Start capturing activity', body: 'Open **Settings → Devices → Link folder**. Choose the device and enter the full project folder path. Then start or resume an agent session in that folder.' },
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
      { heading: 'Choose what appears', body: 'In **Settings → Capture rules**, choose which types of action to skip, record, or put in **Needs attention**. Changes apply to new actions.' },
    ],
    action: { label: 'Open Needs attention', path: routes.inbox },
  },
];

const integrationAction = { label: 'Open Integrations', path: settingsRoutes.integrations };

const integrations: Record<Provider, Omit<DocContent, 'action'>> = {
  github: {
    title: 'GitHub', summary: 'Connect repositories for pull request checks, CI evidence, and comment review.',
    sections: [
      { heading: 'Connect the Reno GitHub App', body: 'Open **Settings → Integrations → GitHub** and choose **Install the GitHub App** when it’s available. On GitHub, pick the account or organization and select the repositories you want Reno to access.' },
      { heading: 'Use a personal token', body: '[Create a fine-grained GitHub token](https://github.com/settings/personal-access-tokens/new). Set **Resource owner** to the account or organization that owns the repositories, then select those repositories. If your organization requires approval, wait for the token to be approved.' },
      { heading: 'Repository permissions', body: 'Give the token **Read** access to Pull requests, Checks, Commit statuses, and Issues for verification. For Undo and Post correction, grant write access to Issues and Pull requests on the repositories you select. Paste the token in **Personal access token** in the GitHub connection.' },
    ],
  },
  slack: {
    title: 'Slack', summary: 'Connect a Slack bot so workflows can send alerts, digests and session summaries.',
    sections: [
      { heading: 'Get a bot token', body: 'In the [Slack App Dashboard](https://api.slack.com/apps), create an app called Reno in your Slack workspace. Open **OAuth & Permissions → Bot Token Scopes**, add the permissions below, and install the app. If Slack asks for approval, request it from your workspace admin.' },
      { heading: 'Permissions by destination', body: 'All destinations use `chat:write`.\n\n- **Direct messages** use `users:read` and `im:write`. Add `users:read.email` for **Send to me**.\n- **Public channels** use `channels:read`. **Private channels** use `groups:read`. Invite the Slack app to the destination channel.\n\nReinstall the app if you change its scopes after installation.' },
      { heading: 'Connect in Reno', body: 'Copy the **Bot token** that starts with `xoxb-`. Paste it into **Slack access token** in **Settings → Integrations → Slack**. Then choose a DM or channel in **Settings → Notifications** and select which activity alerts to send.' },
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
      { heading: 'Create a personal token', body: 'Open [Sentry Personal Tokens](https://sentry.io/settings/account/api/auth-tokens/) and create a token with **Issues & Events → Read** (`event:read`). Use an account with access to the projects you want Reno to check.' },
      { heading: 'Find your organization slug', body: 'Open an issue in your organization and look at the address. If it starts with `acme-team.sentry.io`, enter `acme-team` as the slug.' },
      { heading: 'Connect in Reno', body: 'In **Settings → Integrations → Sentry**, enter the token and organization slug. Select the data region for that Sentry organization, **United States** or **European Union**.' },
    ],
  },
};

export const docGroups = [
  { title: 'Using Reno', articles: basics },
  { title: 'Integrations', articles: providers.map((provider): DocArticle => ({ slug: provider, provider, action: integrationAction, ...integrations[provider] })) },
];
