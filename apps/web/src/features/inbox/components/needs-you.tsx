import { Link } from 'react-router';
import { Button, Callout, Icon } from '@reno/ui';
import type { NeedsYou as Needs } from '../lib/detail';

/** The id of the most useful action's button, so a claim's card can point to it instead of repeating it. */
export const needsActionId = 'needs-action';

/**
 * Why the item is in Needs attention now, one plain sentence per reason (with the tool's own error for a failure), and
 * the most useful thing to do. Once every claim problem resolved, a quiet line says why instead.
 */
export function NeedsYou({ needs, resolved, rulesHref, action }: {
  needs?: Needs; resolved?: string; rulesHref: string;
  /**
   * The most useful action: post the correction for what didn't match, delete a posted key or a loop's extra copies, or
   * copy a prompt to fix a failure. Never red here: the confirm it opens is.
   */
  action?: { label: string; icon: 'send' | 'terminal' | 'trash'; run: () => void };
}) {
  return <>
    {needs && <section className="reviewSection" aria-label="What needs you">
      <Callout tone={needs.tone} icon="attention" title="What needs you">
        <ul className="needsList">
          {needs.lines.map((line) => <li key={line.key}>
            {line.text}
            {line.fix && <> <Link className="inlineLink" to={rulesHref}>{line.fix.label}</Link></>}
            {line.link && <> <a className="inlineLink" href={line.link.href} target="_blank" rel="noreferrer">{line.link.label}</a></>}
            {line.detail && <pre className="command">{line.detail}</pre>}
          </li>)}
        </ul>
        {action && <div className="needsActions">
          <Button id={needsActionId} size="sm" onClick={action.run}><Icon name={action.icon} size={13}/>{action.label}</Button>
        </div>}
      </Callout>
    </section>}
    {resolved && <p className="quietLine" role="status"><Icon name="good" size={14}/>{resolved}</p>}
  </>;
}
