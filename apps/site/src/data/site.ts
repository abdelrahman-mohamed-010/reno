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
  title: 'Reno: run multiple agents, govern what they do in your name',
  description:
    'Open source. Run Claude Code, Cursor and Codex CLI in parallel, see every external action they take in your name, undo mistakes in one click, and automate guardrails with workflows.',
}
