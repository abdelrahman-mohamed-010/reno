import { Link } from 'react-router';
import { Button, IconButton, Logo } from '@reno/ui';
import type { Action } from '@reno/core';
import { useConnectNudge } from '../hooks/use-connect-nudge';

/** One line under an item whose service isn't connected: what connecting adds, and a way to never see it again. */
export function ConnectNudge({ item }: { item: Action }) {
  const nudge = useConnectNudge(item);
  if (!nudge) return null;
  return <div className="connectNudge" role="note">
    <Logo name={nudge.provider} size={16}/>
    <span>Connect {nudge.name} to {nudge.gain}.</span>
    <Button asChild size="sm"><Link to={nudge.href}>Connect</Link></Button>
    <IconButton icon="x" size="sm" label={`Don’t suggest ${nudge.name} again`} onClick={nudge.dismiss}/>
  </div>;
}
