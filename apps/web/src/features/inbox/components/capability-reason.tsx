import { Link } from 'react-router';
import type { Capability } from '@reno/core';

/**
 * Why an action can't run, with its fix as a link: "Add your Slack account to delete messages the agent sent as you."
 * links its first words when they name the fix, else the fix follows; a link to do it at the provider comes last.
 */
export function CapabilityReason({ can, fixHref }: { can: Capability; fixHref?: string }) {
  const { reason, fix, open } = can;
  if (!reason) return null;
  const lead = fix && fixHref && reason.startsWith(fix.label) ? fix.label : undefined;
  return <>
    {lead ? <><Link className="inlineLink" to={fixHref!}>{lead}</Link>{reason.slice(lead.length)}</> : reason}
    {fix && fixHref && !lead && <> <Link className="inlineLink" to={fixHref}>{fix.label}</Link></>}
    {open && <> <a className="inlineLink" href={open.url} target="_blank" rel="noreferrer">{open.label}</a></>}
  </>;
}
