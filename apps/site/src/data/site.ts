/** Links the whole site uses, in one place. */
const repo = 'https://github.com/abdelrahman-mohamed-010/reno'

export const links = {
  repo,
  docs: `${repo}/tree/main/docs`,
  selfHosting: `${repo}/blob/main/docs/self-hosting.md`,
  claims: `${repo}/blob/main/docs/claims.md`,
  security: `${repo}/blob/main/SECURITY.md`,
  license: `${repo}/blob/main/LICENSE`,
  contributing: `${repo}/blob/main/CONTRIBUTING.md`,
  issues: `${repo}/issues`,
  deploy:
    'https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno&env=CONVEX_DEPLOY_KEY&envDescription=Production%20deploy%20key%20from%20your%20Convex%20project&envLink=https%3A%2F%2Fgithub.com%2Fabdelrahman-mohamed-010%2Freno%2Fblob%2Fmain%2Fdocs%2Fself-hosting.md&project-name=reno&repository-name=reno',
}

export const nav = [
  { label: 'How it works', href: '#how' },
  { label: 'Claims', href: '#claims' },
  { label: 'Inbox', href: '#features' },
  { label: 'Workflows', href: '#workflows' },
  { label: 'Self-host', href: '#start' },
]

export const site = {
  title: 'Reno: let your agents loop, and check their work',
  description:
    'Open source. Reno keeps the record of what Claude Code and Cursor say and do in your name, checks their claims against GitHub, Linear and Sentry, and lets you correct or undo it.',
}
