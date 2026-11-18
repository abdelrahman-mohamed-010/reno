import { Link } from 'react-router';
import { Button, Empty } from '@reno/ui';
import { useGithubCallback, useGithubSetup } from '../hooks/use-github-return';

function Failed({ message, back }: { message: string; back: string }) {
  return <Empty icon="alert" title="GitHub wasn’t connected"
    action={<Button asChild><Link to={back}>Back to Integrations</Link></Button>}>{message}</Empty>;
}

export function GithubSetupPage() {
  const { error, back } = useGithubSetup();
  return error ? <Failed message={error} back={back}/>
    : <Empty icon="clock" title="Confirming with GitHub">Sign in to GitHub so Reno can check the installation is yours.</Empty>;
}

export function GithubCallbackPage() {
  const { error, back } = useGithubCallback();
  return error ? <Failed message={error} back={back}/> : <Empty icon="clock" title="Connecting GitHub">Checking the installation with GitHub.</Empty>;
}
