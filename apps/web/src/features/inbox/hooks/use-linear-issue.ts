import { useCallback, useEffect, useRef, useState } from 'react';
import { useAction } from 'convex/react';
import type { Action } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';
import {
  applyLinearChange, linearIssueKey, linearLabelChange,
  type LinearChange, type LinearField, type LinearIssue, type LinearOptions, type PriorityLevel,
} from '../lib/linear-issue';

/** Moving quickly through the list reads only the item the person stops on. */
const settle = 250;
/** What Reno last read for an item. `at`: when that read or change started, so an older answer never replaces a newer one. */
type Entry = { data?: LinearIssue; failed?: boolean; at: number };

/**
 * The Linear issue an item created or updated, as it is in Linear now, and the person's changes to it: status, priority,
 * assignee, project and labels, like in Linear. The issue is read when the item is shown, with Linear connected, and
 * what was read before shows at once while it's read again. The choices (the team's statuses, people, labels and
 * projects) are read once per team, so a picker opens on them, and again behind it each time one opens.
 *
 * A change shows at once and goes to Linear as the person, one at a time in the order they were made; Linear's answer
 * then replaces it. If Linear refuses, the issue is read again, so it shows what Linear has, and the reason is shown.
 */
export function useLinearIssue(item: Action | undefined, connected: boolean) {
  const { workspaceId, toast } = useWorkspace();
  const read = useAction(api.inbox.linearIssue.read);
  const readOptions = useAction(api.inbox.linearIssue.options);
  const update = useAction(api.inbox.linearIssue.update);
  const key = connected ? linearIssueKey(item) : undefined;
  const id = key && item ? item.id : undefined;
  const [issues, setIssues] = useState<Record<string, Entry>>({});
  // Per team, so another item of the same team opens its pickers at once.
  const [choices, setChoices] = useState<Record<string, LinearOptions>>({});
  const [open, setOpenField] = useState<{ item: string; field: LinearField } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const started = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const teamsRead = useRef(new Set<string>());
  const openNow = useRef<{ item: string; field: LinearField } | null>(null);

  const keep = useCallback((itemId: string, at: number, change: Omit<Entry, 'at'>) => setIssues((before) => {
    const entry = before[itemId];
    return entry && entry.at > at ? before : { ...before, [itemId]: { ...entry, ...change, at } };
  }), []);

  const refresh = useCallback(async (itemId: string) => {
    const at = ++started.current;
    try {
      const data = await read({ workspaceId, actionId: itemId });
      keep(itemId, at, { data, failed: false });
      return data;
    } catch (error) {
      keep(itemId, at, { failed: true });
      throw error;
    }
  }, [keep, read, workspaceId]);

  const refreshChoices = useCallback(async (itemId: string, team: string) => {
    teamsRead.current.add(team);
    try {
      const list = await readOptions({ workspaceId, actionId: itemId });
      setChoices((before) => ({ ...before, [team]: list }));
      return list;
    } catch (error) {
      teamsRead.current.delete(team);
      throw error;
    }
  }, [readOptions, workspaceId]);

  // When the item is shown: the issue, then (once per team) its choices, so a picker opens without waiting.
  useEffect(() => {
    if (!id) return;
    const timer = setTimeout(() => {
      refresh(id).then((data) => {
        const team = data.team?.id;
        if (team && !teamsRead.current.has(team)) refreshChoices(id, team).catch(() => undefined);
      }, () => undefined);
    }, settle);
    return () => clearTimeout(timer);
  }, [id, refresh, refreshChoices]);

  const entry = id ? issues[id] : undefined;
  const issue = entry?.data;
  const team = issue?.team?.id;
  const options = team ? choices[team] : undefined;
  const openField = id && open?.item === id ? open.field : null;

  function setOpen(field: LinearField, next: boolean) {
    if (!id) return;
    const now = next ? { item: id, field } : null;
    setOpenField(now);
    openNow.current = now;
    setProblem(null);
    if (next && team) refreshChoices(id, team).catch((error: unknown) => {
      if (openNow.current?.item === id && openNow.current.field === field) setProblem(readableError(error));
    });
  }

  function change(next: LinearChange, close: boolean) {
    if (!id || !issue) return;
    keep(id, ++started.current, { data: applyLinearChange(issue, next, options) });
    if (close) {
      setOpenField(null);
      openNow.current = null;
    }
    setProblem(null);
    queue.current = queue.current.then(async () => {
      const at = ++started.current;
      try {
        const data = await update({ workspaceId, actionId: id, change: next });
        keep(id, at, { data, failed: false });
      } catch (error) {
        const reason = readableError(error);
        if (openNow.current?.item === id && openNow.current.field === next.field) setProblem(reason);
        else toast(reason);
        await refresh(id).catch(() => undefined);
      }
    });
  }

  /** Picking what it already is only closes the list. */
  function pick(field: Exclude<LinearField, 'labels'>, value: string | null, same: boolean) {
    if (same) return setOpen(field, false);
    if (field === 'priority') return change({ field, level: Number(value) as PriorityLevel }, true);
    if (field === 'state') return value && change({ field, id: value }, true);
    change({ field, id: value }, true);
  }

  return {
    key, issue, options,
    /** Nothing read yet: the row keeps its place. */
    loading: Boolean(id && !entry),
    openField, setOpen, problem,
    setState: (state: string) => pick('state', state, state === issue?.state?.id),
    setPriority: (level: PriorityLevel) => pick('priority', String(level), level === (issue?.priority?.level ?? 0)),
    setAssignee: (person: string | null) => pick('assignee', person, person === (issue?.assignee?.id ?? null)),
    setProject: (project: string | null) => pick('project', project, project === (issue?.project?.id ?? null)),
    toggleLabel: (label: string) => { if (issue && options) change(linearLabelChange(issue, options, label), false); },
  };
}
