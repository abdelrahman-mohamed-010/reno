import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useAction } from 'convex/react';
import type { FunctionReturnType } from 'convex/server';
import { githubReviewerPattern, normalizeGithubReviewer, type Action } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { useWorkspace } from '@/lib/workspace';
import { githubPrTarget } from '../lib/github-pr';

export type PullStatus = FunctionReturnType<typeof api.inbox.pullRequest.status>;
export type PullState = PullStatus['state'];
type PullPeople = FunctionReturnType<typeof api.inbox.pullRequest.people>;
type Who = { kind: 'user' | 'team'; name: string; label: string; avatarUrl?: string };
/**
 * One row of the Reviewers list: a reviewer, or someone who can be asked. `asked` shows what the person last chose, before
 * GitHub answers (`pending`). `typed`: a username typed in the search that isn't in the list.
 */
export type ReviewerRow = Who & { key: string; asked: boolean; review?: PullStatus['reviewers'][number]['review']; pending: boolean; typed?: boolean };
/** What Reno last read for an item. `at`: when that read started, so an older read never replaces a newer one. */
type Entry = { data?: PullStatus; problem?: string; at: number };

const rowKey = (kind: Who['kind'], name: string) => `${kind}:${name.toLowerCase()}`;
/** Moving quickly through the list reads only the item the person stops on. */
const settle = 250;

/** The list's order when it opens: reviewers first, as GitHub lists them, then everyone else. It then stays put. */
function orderOf(status: PullStatus, list: PullPeople) {
  return [
    ...status.reviewers.map(({ kind, name }) => rowKey(kind, name)),
    ...list.people.map(({ name }) => rowKey('user', name)),
    ...list.teams.map(({ name }) => rowKey('team', name)),
  ];
}

/**
 * An item that is a GitHub pull request: its state (the toolbar shows it) and the Reviewers list. Both are read when the
 * item is shown, so Reviewers opens on what Reno already has and reads GitHub again behind it. Checking someone asks
 * them to review and unchecking takes the request back, right away, like GitHub; rows stay where they are, so the list
 * doesn't move under the pointer. Changes go to GitHub one at a time, in the order they were made.
 */
export function usePullRequest(item?: Action) {
  const { workspaceId, toast } = useWorkspace();
  const target = item ? githubPrTarget(item) : undefined;
  const id = item && target ? item.id : undefined;
  const repo = target?.repo;
  const readStatus = useAction(api.inbox.pullRequest.status);
  const readPeople = useAction(api.inbox.pullRequest.people);
  const askAction = useAction(api.inbox.pullRequest.ask);
  const withdrawAction = useAction(api.inbox.pullRequest.withdraw);
  const draftAction = useAction(api.inbox.pullRequest.toDraft);
  // Kept per item (state) and per repository (who can be asked), so another item never shows this one's.
  const [statuses, setStatuses] = useState<Record<string, Entry>>({});
  const [people, setPeople] = useState<Record<string, PullPeople>>({});
  const [order, setOrder] = useState<{ for: string; keys: string[] } | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [pending, setPending] = useState<Record<string, { asked: boolean; seq: number; who: Who }>>({});
  const [query, setQuery] = useState('');
  const [draftFor, setDraftFor] = useState<string | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftProblem, setDraftProblem] = useState<string | null>(null);
  const started = useRef(0);
  const sequence = useRef(0);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const openNow = useRef<string | null>(null);
  const peopleRead = useRef(new Set<string>());

  const keep = useCallback((itemId: string, at: number, change: Omit<Entry, 'at'>) => setStatuses((before) => {
    const entry = before[itemId];
    return entry && entry.at > at ? before : { ...before, [itemId]: { ...entry, ...change, at } };
  }), []);

  const refreshStatus = useCallback(async (itemId: string) => {
    const at = ++started.current;
    try {
      const data = await readStatus({ workspaceId, actionId: itemId });
      keep(itemId, at, { data, problem: undefined });
      return data;
    } catch (error) {
      keep(itemId, at, { problem: readableError(error) });
      throw error;
    }
  }, [keep, readStatus, workspaceId]);

  const refreshPeople = useCallback(async (itemId: string, itemRepo: string) => {
    peopleRead.current.add(itemRepo);
    try {
      const list = await readPeople({ workspaceId, actionId: itemId });
      setPeople((before) => ({ ...before, [itemRepo]: list }));
      return list;
    } catch (error) {
      peopleRead.current.delete(itemRepo);
      throw error;
    }
  }, [readPeople, workspaceId]);

  // When the item is shown: its state, and (once per repository) who can be asked, so Reviewers opens without waiting.
  useEffect(() => {
    if (!id || !repo) return;
    const timer = setTimeout(() => {
      refreshStatus(id).catch(() => undefined);
      if (!peopleRead.current.has(repo)) refreshPeople(id, repo).catch(() => undefined);
    }, settle);
    return () => clearTimeout(timer);
  }, [id, repo, refreshStatus, refreshPeople]);

  const current = id ? statuses[id] : undefined;
  const state = current?.data?.state;
  const open = Boolean(id && openFor === id);
  /** Reviewers change while it's open or a draft; not once it's merged or closed. */
  const canAsk = state === 'open' || state === 'draft';

  function setOpen(next: boolean) {
    if (!id || !repo) return;
    setOpenFor(next ? id : null);
    openNow.current = next ? id : null;
    setProblem(null);
    setQuery('');
    setPending({});
    if (!next) return;
    // Shown at once from what Reno already read, then read again behind it. Anyone new joins the end: nothing moves.
    const known = statuses[id]?.data;
    const list = people[repo];
    setOrder(known && list ? { for: id, keys: orderOf(known, list) } : null);
    Promise.all([refreshStatus(id), refreshPeople(id, repo)]).then(
      ([data, fresh]) => {
        if (openNow.current !== id) return;
        setOrder((before) => ({ for: id, keys: before?.for === id ? [...before.keys, ...orderOf(data, fresh)] : orderOf(data, fresh) }));
      },
      (error: unknown) => { if (openNow.current === id) setProblem(readableError(error)); });
  }

  function toggle(row: Pick<ReviewerRow, 'kind' | 'name' | 'label' | 'avatarUrl' | 'asked' | 'typed'>) {
    if (!id || !canAsk) return;
    const key = rowKey(row.kind, row.name);
    const asked = !row.asked;
    const seq = ++sequence.current;
    const who: Who = { kind: row.kind, name: row.name, label: row.label, ...row.avatarUrl ? { avatarUrl: row.avatarUrl } : {} };
    setProblem(null);
    // A typed name becomes the first row; otherwise the search stays, so the rows under the pointer don't move.
    if (row.typed) {
      setQuery('');
      setOrder((before) => before?.for === id ? { for: id, keys: [key, ...before.keys] } : before);
    }
    setPending((before) => ({ ...before, [key]: { asked, seq, who } }));
    queue.current = queue.current.then(async () => {
      const at = ++started.current;
      try {
        const data = await (asked ? askAction : withdrawAction)({ workspaceId, actionId: id, kind: row.kind, name: row.name });
        keep(id, at, { data, problem: undefined });
      } catch (error) {
        setProblem(readableError(error));
      } finally {
        setPending((before) => {
          if (before[key]?.seq !== seq) return before;
          const rest = { ...before };
          delete rest[key];
          return rest;
        });
      }
    });
  }

  // The rows: reviewers and everyone who can be asked, in the order they had when the list opened.
  const list = repo && order?.for === id ? people[repo] : undefined;
  const author = current?.data?.author?.toLowerCase();
  const rows = new Map<string, ReviewerRow>();
  if (current?.data && list) {
    for (const reviewer of current.data.reviewers) rows.set(rowKey(reviewer.kind, reviewer.name), { ...reviewer, key: rowKey(reviewer.kind, reviewer.name), pending: false });
    for (const person of list.people) {
      const key = rowKey('user', person.name);
      if (!rows.has(key) && person.name.toLowerCase() !== author) rows.set(key, { kind: 'user', ...person, label: `@${person.name}`, key, asked: false, pending: false });
    }
    for (const team of list.teams) {
      const key = rowKey('team', team.name);
      if (!rows.has(key)) rows.set(key, { kind: 'team', ...team, key, asked: false, pending: false });
    }
    for (const [key, change] of Object.entries(pending)) {
      const row = rows.get(key);
      rows.set(key, row ? { ...row, asked: change.asked, pending: true } : { ...change.who, key, asked: change.asked, pending: true });
    }
  }
  const rank = new Map<string, number>();
  order?.keys.forEach((key, index) => { if (!rank.has(key)) rank.set(key, index); });
  // Someone GitHub adds while the list is open goes last, so the rows already shown don't move.
  const ordered = [...rows.values()].sort((a, b) => (rank.get(a.key) ?? Infinity) - (rank.get(b.key) ?? Infinity));

  // Search only when GitHub may have more people than it sent; a short list shows everyone.
  const searchable = Boolean(list && !list.complete);
  const term = searchable ? query.trim().replace(/^@+/, '').toLowerCase() : '';
  // Merged or closed: only who was asked or reviewed; no one else can be asked now.
  const relevant = canAsk ? ordered : ordered.filter(({ asked, review }) => asked || review);
  const shown = term ? relevant.filter(({ label }) => label.toLowerCase().includes(term)) : relevant;
  const typed = searchable ? normalizeGithubReviewer(query) : '';
  if (canAsk && typed && githubReviewerPattern.test(typed) && !rows.has(rowKey('user', typed)) && typed.toLowerCase() !== author) {
    shown.push({ kind: 'user', name: typed, label: `@${typed}`, key: rowKey('user', typed), asked: false, pending: false, typed: true });
  }

  /** Enter asks the first match that isn't asked yet. */
  function onSearchKey(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    const first = shown.find(({ asked }) => !asked);
    if (first) toggle(first);
  }

  async function moveToDraft() {
    if (!id || !target || draftBusy) return;
    setDraftBusy(true);
    setDraftProblem(null);
    const at = ++started.current;
    try {
      const data = await draftAction({ workspaceId, actionId: id });
      keep(id, at, { data, problem: undefined });
      setDraftFor(null);
      toast(`Moved #${target.pr} back to draft. No one can merge it until it’s marked ready.`);
    } catch (error) {
      setDraftProblem(readableError(error));
    } finally {
      setDraftBusy(false);
    }
  }

  return {
    target, status: current?.data, statusProblem: current?.data ? undefined : current?.problem, canAsk,
    open, setOpen, loading: open && !(current?.data && list) && !problem, problem,
    rows: shown, searchable, query, setQuery, onSearchKey, toggle,
    draft: {
      open: Boolean(id && draftFor === id),
      setOpen: (next: boolean) => { setDraftFor(next && id ? id : null); setDraftProblem(null); },
      busy: draftBusy, problem: draftProblem, run: () => void moveToDraft(),
    },
  };
}
