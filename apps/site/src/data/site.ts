/** Links the whole site uses, in one place. */
const repo = 'https://github.com/abdelrahman-mohamed-010/reno'

export const links = {
  repo,
  docs: `${repo}/tree/main/docs`,
  usingReno: `${repo}/blob/main/docs/using-reno.md`,
  selfHosting: `${repo}/blob/main/docs/self-hosting.md`,
  claims: `${repo}/blob/main/docs/claims.md`,
  security: `${repo}/blob/main/SECURITY.md`,
  license: `${repo}/blob/main/LICENSE`,
  contributing: `${repo}/blob/main/CONTRIBUTING.md`,
  issues: `${repo}/issues`,
  waitlist: 'https://tally.so/r/5X1x9N',
  deploy:
    'https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno&env=CONVEX_DEPLOY_KEY&envDescription=Production%20deploy%20key%20from%20your%20Convex%20project&envLink=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno%2Fblob%2Fmain%2Fdocs%2Fself-hosting.md&project-name=reno&repository-name=reno',
}

export const nav = [
  { label: 'How it works', href: '#how' },
  { label: 'Governance', href: '#governance' },
  { label: 'Undo', href: '#undo' },
  { label: 'Workflows', href: '#workflows' },
  { label: 'Self-host', href: '#start' },
]

export const site = {
  title: 'Reno — Run parallel coding agents without risking your name or production',
  description:
    'Open source. Run Claude Code, Cursor and Codex CLI in parallel with permission prompts off. Reno captures every pull request, Slack message, deploy and database write in one inbox, with one-click Undo and automated guardrails.',
}
