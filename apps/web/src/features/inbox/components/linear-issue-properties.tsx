import type { ReactNode } from 'react';
import { Link } from 'react-router';
import {
  Avatar, Button, ColorDot, Icon, Logo, Popover, PopoverContent, PopoverPortal, PopoverTrigger, PriorityGlyph, ProjectGlyph, PropertyPicker,
  StatusGlyph, type PickerOption,
} from '@reno/ui';
import type { useConnectNudge } from '../hooks/use-connect-nudge';
import type { useLinearIssue } from '../hooks/use-linear-issue';
import { linearPriorities, type LinearField, type LinearIssue, type PriorityLevel } from '../lib/linear-issue';

type Linear = ReturnType<typeof useLinearIssue>;
type Nudge = NonNullable<ReturnType<typeof useConnectNudge>>;
/** The "nothing" choice of an optional property, such as No assignee. Linear's own ids are UUIDs, so it can't clash. */
const none = 'none';
/** Labels shown in the row; the rest are counted, and all of them are in the picker. */
const shownLabels = 3;

function Person({ name, src }: { name: string; src?: string }) {
  return <Avatar name={name} src={src} appearance="person" decorative/>;
}
function NoOne() {
  return <span className="linearNoOne" aria-hidden="true"><Icon name="user" size={10}/></span>;
}

/**
 * A property's button: its icon and value, or only its icon, quiet, when it isn't set. `named`: its icon and the
 * property's name, quiet, for an issue Reno can't read because Linear isn't connected.
 */
function Property({ empty, named, children, ...props }: { empty?: boolean; named?: boolean; children: ReactNode }) {
  return <Button {...props} variant="ghost" className="linearProp" data-empty={empty || undefined} data-named={named || undefined}>{children}</Button>;
}

/** The row's places, by name, in the order the row shows them. */
const unreadProperties: { name: string; icon: ReactNode }[] = [
  { name: 'Status', icon: <StatusGlyph kind="backlog"/> },
  { name: 'Priority', icon: <PriorityGlyph level={0}/> },
  { name: 'Assignee', icon: <NoOne/> },
  { name: 'Project', icon: <ProjectGlyph/> },
  { name: 'Labels', icon: <Icon name="label" size={14}/> },
];

/**
 * The row for an issue the agent created or updated while Linear isn't connected: the same places, named and quiet,
 * never a made-up value, and a way to connect. Any of them says what connecting shows here. It stands in for the
 * "Connect Linear" line at the end of the item, so the item asks once; Not now hides both.
 */
export function LinearIssuePreview({ issueKey, nudge }: { issueKey: string; nudge: Nudge }) {
  return <div className="linearProps" role="group" aria-label={`${issueKey} in Linear`}>
    {unreadProperties.map(({ name, icon }) => <Popover key={name}>
      <PopoverTrigger asChild><Property named>{icon}{name}</Property></PopoverTrigger>
      <PopoverPortal>
        <PopoverContent align="start" sideOffset={4} collisionPadding={8} className="linearConnectPopover" aria-label={`See ${issueKey} in Linear`}>
          <p className="linearConnectTitle"><Logo name="linear" size={14}/>See {issueKey} as it is in Linear</p>
          <p className="linearConnectText">
            Its status, priority, assignee, project and labels, here on the item. Change them without leaving Reno, and
            claims like “{issueKey} is done” are checked against Linear.
          </p>
          <span className="linearConnectButtons">
            <Button size="sm" variant="ghost" onClick={nudge.dismiss}>Not now</Button>
            <Button size="sm" variant="primary" asChild><Link to={nudge.href}>Connect Linear</Link></Button>
          </span>
        </PopoverContent>
      </PopoverPortal>
    </Popover>)}
    <span className="linearPropsDivider" aria-hidden="true"/>
    <Button size="sm" asChild className="linearConnect"><Link to={nudge.href}><Logo name="linear" size={14}/>Connect Linear to see these</Link></Button>
  </div>;
}

function Field({ linear, field, label, placeholder, options, onPick, multi, children }: {
  linear: Linear; field: LinearField; label: string; placeholder: string; options: PickerOption[];
  onPick: (id: string) => void; multi?: boolean; children: ReactNode;
}) {
  // Priorities are always the same five; the rest come from Linear.
  const fixed = field === 'priority';
  return <PropertyPicker label={label} placeholder={placeholder} open={linear.openField === field}
    onOpenChange={(next) => linear.setOpen(field, next)} options={options} multi={multi} onPick={onPick}
    loading={!fixed && !linear.options && !linear.problem} problem={linear.openField === field ? linear.problem : null}>
    {children}
  </PropertyPicker>;
}

/** Each property's choices, with what the issue has now checked, kept in the list even when the team no longer offers it. */
function choices(issue: LinearIssue, options: Linear['options']) {
  const people = options?.people ?? [];
  const projects = options?.projects ?? [];
  const labels = options?.labels ?? [];
  const { assignee, project } = issue;
  return {
    states: (options?.states ?? []).map((state): PickerOption => ({
      id: state.id, label: state.name, icon: <StatusGlyph kind={state.type} color={state.color}/>, selected: state.id === issue.state?.id,
    })),
    priorities: linearPriorities.map(({ level, label }): PickerOption => ({
      id: String(level), label, icon: <PriorityGlyph level={level}/>, selected: level === (issue.priority?.level ?? 0),
    })),
    people: [
      { id: none, label: 'No assignee', icon: <NoOne/>, selected: !assignee },
      ...[...assignee && !people.some(({ id }) => id === assignee.id) ? [{ ...assignee, me: false }] : [], ...people].map((person): PickerOption => ({
        id: person.id, label: person.name, detail: person.me ? 'you' : undefined, icon: <Person name={person.name} src={person.avatarUrl}/>, selected: person.id === assignee?.id,
      })),
    ],
    projects: [
      { id: none, label: 'No project', icon: <ProjectGlyph/>, selected: !project },
      ...[...project && !projects.some(({ id }) => id === project.id) ? [project] : [], ...projects].map((each): PickerOption => ({
        id: each.id, label: each.name, icon: <ProjectGlyph color={each.color}/>, selected: each.id === project?.id,
      })),
    ],
    labels: [...issue.labels.filter(({ id }) => !labels.some((label) => label.id === id)), ...labels].map((label): PickerOption => ({
      id: label.id, label: label.name, detail: label.group, icon: <ColorDot color={label.color}/>, selected: issue.labels.some(({ id }) => id === label.id),
    })),
  };
}

/**
 * The Linear issue the agent created or updated, as it is in Linear now, just above what the agent sent: status,
 * priority, assignee, project and labels, the way Linear shows an issue's properties. Each is a button that changes it in
 * Linear, as the person, from a small list. Labels come last, so changing them never moves the others.
 */
export function LinearIssueProperties({ linear }: { linear: Linear }) {
  const { issue, loading, key } = linear;
  if (!key || (!issue && !loading)) return null;
  // While Linear answers, the first time: the row's place, so nothing moves when it fills in.
  if (!issue) return <div className="linearProps" aria-busy="true" aria-label={`Reading ${key} from Linear`}>
    <span className="linearPropSkel w-24"/><span className="linearPropSkel w-16"/><span className="linearPropSkel w-20"/>
  </div>;
  const { state, priority, assignee, project, labels } = issue;
  const list = choices(issue, linear.options);
  const optional = (pick: (id: string | null) => void) => (id: string) => pick(id === none ? null : id);
  return <div className="linearProps" role="group" aria-label={`${issue.key} in Linear`}>
    <Field linear={linear} field="state" label="Change status" placeholder="Change status…" options={list.states} onPick={linear.setState}>
      <Property empty={!state}>
        {state ? <><StatusGlyph kind={state.type} color={state.color}/>{state.name}</> : <StatusGlyph kind="backlog"/>}
      </Property>
    </Field>
    <Field linear={linear} field="priority" label={priority ? 'Change priority' : 'Set priority'} placeholder="Set priority to…"
      options={list.priorities} onPick={(level) => linear.setPriority(Number(level) as PriorityLevel)}>
      <Property empty={!priority}>
        <PriorityGlyph level={priority?.level ?? 0}/>{priority?.label}
      </Property>
    </Field>
    <Field linear={linear} field="assignee" label={assignee ? 'Change assignee' : 'Assign'} placeholder="Assign to…"
      options={list.people} onPick={optional(linear.setAssignee)}>
      <Property empty={!assignee}>
        {assignee ? <><Person name={assignee.name} src={assignee.avatarUrl}/>{assignee.name}</> : <NoOne/>}
      </Property>
    </Field>
    <Field linear={linear} field="project" label={project ? 'Change project' : 'Add to project'} placeholder="Add to project…"
      options={list.projects} onPick={optional(linear.setProject)}>
      <Property empty={!project}>
        <ProjectGlyph color={project?.color}/>{project?.name}
      </Property>
    </Field>
    <Field linear={linear} field="labels" label={labels.length ? 'Change labels' : 'Add labels'} placeholder="Change labels…"
      options={list.labels} onPick={linear.toggleLabel} multi>
      <Property empty={!labels.length}>
        {labels.length
          ? <span className="linearLabels">
            {labels.slice(0, shownLabels).map(({ id, name, color }) => <span key={id} className="linearLabel"><ColorDot color={color}/>{name}</span>)}
            {labels.length > shownLabels && <span className="linearLabel">+{labels.length - shownLabels}</span>}
          </span>
          : <Icon name="label" size={14}/>}
      </Property>
    </Field>
  </div>;
}
