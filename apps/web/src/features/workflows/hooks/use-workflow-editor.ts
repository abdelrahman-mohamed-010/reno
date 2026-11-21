import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { useBlocker, useNavigate } from 'react-router';
import { checkWorkflow, parseDefinition, workflowName, type ReadinessContext } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { createEditorStore, isDirty, toDefinition, type Graph } from '../store/editor-store';

export type SaveState = 'saved' | 'unsaved' | 'saving' | 'error' | 'conflict';
const autosaveDelay = 800;

/** What the workspace has connected, which decides which steps can run. */
export function useReadiness(): ReadinessContext {
  const { snapshot } = useWorkspace();
  const config = useQuery(api.system.config.config, {});
  return useMemo(() => {
    const connected = new Set(snapshot.integrations.filter(({ connected }) => connected).map(({ provider }) => provider));
    return {
      connected, email: connected.has('email') || (config?.email ?? false),
      slackTeam: snapshot.integrations.find(({ provider }) => provider === 'slack')?.team,
      slackAccount: snapshot.integrations.some(({ provider, slackAccount }) => provider === 'slack' && slackAccount && !slackAccount.error),
    };
  }, [snapshot.integrations, config?.email]);
}

/**
 * Loads a workflow into an editor store and keeps the server in step: problems are checked as the graph changes,
 * changes save on their own shortly after, and leaving waits for the last save.
 */
export function useWorkflowEditor(id: Id<'workflows'>) {
  const { workspaceId, toast } = useWorkspace();
  const navigate = useNavigate();
  const workflow = useQuery(api.workflows.manage.get, { workspaceId, id });
  const save = useMutation(api.workflows.manage.save);
  const setEnabledMutation = useMutation(api.workflows.manage.setEnabled);
  const removeMutation = useMutation(api.workflows.manage.remove);
  const duplicateMutation = useMutation(api.workflows.manage.duplicate);
  const [store] = useState(() => createEditorStore());
  const [state, setState] = useState<SaveState>('saved');
  const [error, setError] = useState<string>();
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const readiness = useReadiness();
  const inFlight = useRef<Promise<boolean> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Load the workflow once, and again when it changed elsewhere while this editor has nothing unsaved.
  useEffect(() => {
    if (!workflow) return;
    const current = store.getState();
    const parsed = parseDefinition(workflow.definition);
    if (!parsed.ok) return;
    if (!loaded) {
      current.actions.load(parsed.definition, workflow.name, workflow.revision);
      setLoaded(true);
      return;
    }
    if (workflow.revision <= current.saved.revision || isDirty(current) || inFlight.current) return;
    const same = JSON.stringify(toDefinition(current.graph)) === JSON.stringify(parsed.definition) && current.name === workflow.name;
    if (same) current.actions.markSaved(current.graph, current.name, workflow.revision);
    else current.actions.load(parsed.definition, workflow.name, workflow.revision);
  }, [workflow, loaded, store]);

  // Problems, checked whenever the graph or the workspace's connections change.
  useEffect(() => {
    const check = () => store.getState().actions.setIssues(checkWorkflow(toDefinition(store.getState().graph), readiness));
    check();
    return store.subscribe((next, previous) => { if (next.graph !== previous.graph) check(); });
  }, [store, readiness]);

  const flush = useCallback(async (force = false): Promise<boolean> => {
    clearTimeout(timer.current);
    if (inFlight.current) await inFlight.current;
    const snapshot = store.getState();
    if (!isDirty(snapshot) && !force) { setState('saved'); return true; }
    const name = workflowName.safeParse(snapshot.name);
    if (!name.success) { setState('error'); setError(name.error.issues[0]?.message ?? 'Name the workflow.'); return false; }
    const graph: Graph = snapshot.graph;
    setState('saving');
    const attempt = save({ workspaceId, id, revision: snapshot.saved.revision, name: name.data, definition: toDefinition(graph), force })
      .then((result) => {
        if (!result.ok) { setState('conflict'); setError('This workflow changed in another tab or window.'); return false; }
        store.getState().actions.markSaved(graph, snapshot.name, result.revision);
        setError(undefined);
        setState(isDirty(store.getState()) ? 'unsaved' : 'saved');
        return true;
      })
      .catch((reason: unknown) => { setState('error'); setError(readableError(reason, 'Reno couldn’t save this workflow. Check your connection and try again.')); return false; })
      .finally(() => { inFlight.current = null; });
    inFlight.current = attempt;
    const saved = await attempt;
    // Changes made while the save was in flight get their own save.
    if (saved && isDirty(store.getState())) timer.current = setTimeout(() => void flush(), autosaveDelay);
    return saved;
  }, [store, save, workspaceId, id]);

  // Save shortly after each change.
  useEffect(() => store.subscribe((next, previous) => {
    if (next.graph === previous.graph && next.name === previous.name) return;
    if (!isDirty(next)) { if (!inFlight.current) setState('saved'); return; }
    setState((current) => current === 'conflict' ? current : 'unsaved');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), autosaveDelay);
  }), [store, flush]);

  // Leaving: wait for the last save, and ask only when it fails.
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    currentLocation.pathname !== nextLocation.pathname && (isDirty(store.getState()) || Boolean(inFlight.current)));
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    void flush().then((saved) => { if (saved && blocker.state === 'blocked') blocker.proceed(); });
  }, [blocker, flush]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (isDirty(store.getState()) || inFlight.current) event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => { window.removeEventListener('beforeunload', warn); clearTimeout(timer.current); };
  }, [store]);
  // Save straight away when the editor closes.
  useEffect(() => () => { if (isDirty(store.getState())) void flush(); }, [store, flush]);

  async function run(task: () => Promise<unknown>, done?: string) {
    setPending(true);
    try { await task(); if (done) toast(done); }
    catch (reason) { toast(readableError(reason)); }
    finally { setPending(false); }
  }

  return {
    store, loading: workflow === undefined, missing: workflow === null, loaded, enabled: workflow?.enabled ?? false,
    saveState: state, saveError: error, pending, readiness,
    leaving: blocker.state === 'blocked' && (state === 'error' || state === 'conflict'),
    stay: () => { if (blocker.state === 'blocked') blocker.reset(); },
    leaveAnyway: () => { if (blocker.state === 'blocked') blocker.proceed(); },
    saveNow: () => void flush(),
    overwrite: () => void flush(true),
    reload: () => {
      if (!workflow) return;
      const parsed = parseDefinition(workflow.definition);
      if (parsed.ok) store.getState().actions.load(parsed.definition, workflow.name, workflow.revision);
      setState('saved');
      setError(undefined);
    },
    setEnabled: (enabled: boolean) => run(async () => {
      if (!await flush()) throw new Error('Save the workflow first.');
      await setEnabledMutation({ workspaceId, id, enabled });
    }, enabled ? 'Workflow turned on' : 'Workflow turned off'),
    duplicate: () => run(async () => {
      await flush();
      const copy = await duplicateMutation({ workspaceId, id });
      void navigate(workspaceHref(workflowRoutes.editor(copy), workspaceId));
    }, 'Workflow duplicated. The copy is off.'),
    remove: () => run(async () => {
      clearTimeout(timer.current);
      store.getState().actions.markSaved(store.getState().graph, store.getState().name, store.getState().saved.revision);
      await removeMutation({ workspaceId, id });
      void navigate(workspaceHref(workflowRoutes.list, workspaceId));
    }, 'Workflow deleted'),
  };
}
