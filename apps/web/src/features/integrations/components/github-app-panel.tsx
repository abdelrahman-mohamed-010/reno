import { Button, Chip, Icon } from '@reno/ui';
import { manageUrl, type GithubApp } from '../hooks/use-github-app';

const access = [
  'Reads pull requests, reviews, CI results and issues to check the agent’s claims',
  'Writes only when you click Undo or Post correction, as the Reno app, not as you',
  'Only on the repositories you choose on GitHub. Each token lasts an hour and covers one repository',
];

/** The recommended way to connect GitHub. The personal token form stays below it as a fallback. */
export function GithubAppPanel({ app }: { app: GithubApp }) {
  const connected = app.installations.length > 0;
  return <section className="permissionBox" aria-label="Reno GitHub App">
    <strong>Reno GitHub App (recommended)</strong>
    <ul className="my-(--space-2) grid gap-1.5">
      {access.map((line) => <li key={line} className="flex items-start gap-2">
        <span className="mt-0.5 shrink-0 text-ok" aria-hidden><Icon name="check" size={14}/></span>{line}
      </li>)}
    </ul>
    {connected && <ul className="mb-(--space-3) grid gap-2" aria-label="GitHub installations">
      {app.installations.map((row) => <li key={row.account} className="flex flex-wrap items-center gap-2">
        <Chip tone="ok" icon="good">{row.account}</Chip>
        <span className="text-ink-3">{row.selection === 'all' ? 'All repositories' : 'Selected repositories'}</span>
        <a className="text-brand underline" href={manageUrl(row.account, row.type)} target="_blank" rel="noreferrer">Manage on GitHub</a>
      </li>)}
    </ul>}
    {app.usesToken && <p className="mb-(--space-3) text-ink-3">This workspace uses a personal access token now. Installing the app replaces it.</p>}
    <div><Button variant={connected ? 'default' : 'primary'} disabled={app.installing} onClick={app.install}>
      <Icon name="github" size={14}/>{app.installing ? 'Opening GitHub…' : connected ? 'Add another account or organization' : 'Install the GitHub App'}
    </Button></div>
  </section>;
}
