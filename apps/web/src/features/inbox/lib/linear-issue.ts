import type { FunctionArgs, FunctionReturnType } from 'convex/server';
import type { Action } from '@reno/core';
import type { api } from '@/lib/convex';

export type LinearIssue = FunctionReturnType<typeof api.inbox.linearIssue.read>;
export type LinearOptions = FunctionReturnType<typeof api.inbox.linearIssue.options>;
export type LinearChange = FunctionArgs<typeof api.inbox.linearIssue.update>['change'];
export type LinearField = LinearChange['field'];
export type PriorityLevel = 0 | 1 | 2 | 3 | 4;

/** Linear's priorities, in the order its picker lists them. */
export const linearPriorities: { level: PriorityLevel; label: string }[] = [
  { level: 0, label: 'No priority' }, { level: 1, label: 'Urgent' }, { level: 2, label: 'High' }, { level: 3, label: 'Medium' }, { level: 4, label: 'Low' },
];

const issueKey = /^[A-Z][A-Z0-9]*-\d+$/i;

/** The Linear issue an item created or updated (ENG-14), when the item names it and the write went through. */
export function linearIssueKey(item?: Pick<Action, 'app' | 'type' | 'result' | 'refs'>) {
  if (item?.app !== 'linear' || (item.type !== 'issue_create' && item.type !== 'issue_update') || item.result === 'error') return undefined;
  return item.refs.issue && issueKey.test(item.refs.issue) ? item.refs.issue.toUpperCase() : undefined;
}

/** The issue with a change made, shown until Linear answers. A choice Reno doesn't know leaves the issue as it was. */
export function applyLinearChange(issue: LinearIssue, change: LinearChange, options?: LinearOptions): LinearIssue {
  const without = <K extends keyof LinearIssue>(key: K) => {
    const rest = { ...issue };
    delete rest[key];
    return rest;
  };
  switch (change.field) {
    case 'state': {
      const state = options?.states.find(({ id }) => id === change.id);
      return state ? { ...issue, state } : issue;
    }
    case 'priority': {
      const priority = linearPriorities.find(({ level }) => level === change.level);
      return priority?.level ? { ...issue, priority: { level: priority.level, label: priority.label } } : without('priority');
    }
    case 'assignee': {
      if (!change.id) return without('assignee');
      const person = options?.people.find(({ id }) => id === change.id);
      return person ? { ...issue, assignee: { id: person.id, name: person.name, ...person.avatarUrl ? { avatarUrl: person.avatarUrl } : {} } } : issue;
    }
    case 'project': {
      if (!change.id) return without('project');
      const project = options?.projects.find(({ id }) => id === change.id);
      return project ? { ...issue, project } : issue;
    }
    case 'labels': {
      const removed = new Set(change.remove);
      const added = change.add.flatMap((added) => {
        const label = options?.labels.find(({ id }) => id === added);
        return label ? [{ id: label.id, name: label.name, ...label.color ? { color: label.color } : {}, ...label.group ? { group: label.group } : {} }] : [];
      });
      return { ...issue, labels: [...issue.labels.filter(({ id }) => !removed.has(id)), ...added] };
    }
  }
}

/**
 * Checking or unchecking a label. Linear allows one label from a group (one Type, say), so checking one takes the
 * group's other label off, as Linear's own picker does.
 */
export function linearLabelChange(issue: LinearIssue, options: LinearOptions, labelId: string): LinearChange {
  if (issue.labels.some(({ id }) => id === labelId)) return { field: 'labels', add: [], remove: [labelId] };
  const group = options.labels.find(({ id }) => id === labelId)?.groupId;
  const siblings = group
    ? issue.labels.filter(({ id }) => options.labels.find((label) => label.id === id)?.groupId === group).map(({ id }) => id) : [];
  return { field: 'labels', add: [labelId], remove: siblings };
}
