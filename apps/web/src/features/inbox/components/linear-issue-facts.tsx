import { Avatar, ColorDot, Hint, PriorityGlyph, StatusGlyph } from '@reno/ui';
import type { useLinearIssue } from '../hooks/use-linear-issue';

/**
 * The Linear issue the agent created or updated, as it is in Linear now, under the item's header: its status, priority,
 * labels, who it's assigned to, and its team and project. One quiet row, like Linear's own issue header, so a wrong
 * team, label or owner shows at a glance.
 */
export function LinearIssueFacts({ linear }: { linear: ReturnType<typeof useLinearIssue> }) {
  const { issue, loading, key } = linear;
  if (!key || (!issue && !loading)) return null;
  // While Linear answers: the row's place, so nothing moves when it fills in.
  if (!issue) return <div className="linearFacts" aria-busy="true" aria-label={`Reading ${key} from Linear`}>
    <span className="linearFactSkel w-20"/><span className="linearFactSkel w-14"/><span className="linearFactSkel w-24"/>
  </div>;
  const { state, priority, labels, assignee, team, project } = issue;
  return <div className="linearFacts" aria-label={`${issue.key} in Linear`}>
    {state && <Hint label="Status in Linear"><span className="linearFact"><StatusGlyph kind={state.type} color={state.color}/>{state.name}</span></Hint>}
    {priority && <Hint label="Priority"><span className="linearFact"><PriorityGlyph level={priority.level}/>{priority.label}</span></Hint>}
    {labels.map(({ name, color }) => <span key={name} className="linearFact"><ColorDot color={color}/>{name}</span>)}
    <Hint label="Assignee">
      <span className="linearFact" data-quiet={assignee ? undefined : ''}>
        {assignee ? <><span className="linearAvatar"><Avatar name={assignee.name} src={assignee.avatarUrl} appearance="account" decorative/></span>{assignee.name}</> : 'No assignee'}
      </span>
    </Hint>
    {team && <Hint label={project ? 'Team and project' : 'Team'}><span className="linearFact" data-quiet="">{[team.name, project].filter(Boolean).join(' · ')}</span></Hint>}
  </div>;
}
