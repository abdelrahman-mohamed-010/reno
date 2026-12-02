import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { useNavigate } from 'react-router';
import { findTemplate, templateGroups, workflowTemplates, type WorkflowTemplate } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useWaitingActions } from './use-runs';

const hour = 60 * 60 * 1000;

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The templates shown when a workspace has no workflows yet: the first steps most people take. */
const featuredIds = ['claim-false-dm', 'pull-request-ci', 'daily-digest'];

/** A template with its step types, for its card's chain of glyphs. */
const withSteps = (template: WorkflowTemplate) => ({ ...template, steps: template.build({ timeZone: 'UTC' }).nodes.map((node) => node.type) });

/** Starting a workflow, blank or from a template, and opening it in the editor. Shared by Workflows and Templates. */
export function useStartWorkflow() {
  const { workspaceId, toast } = useWorkspace();
  const navigate = useNavigate();
  const create = useMutation(api.workflows.manage.create);
  const [busy, setBusy] = useState<string | null>(null);
  const open = (id: string) => void navigate(workspaceHref(workflowRoutes.editor(id), workspaceId));
  async function guard(key: string, task: () => Promise<void>) {
    setBusy(key);
    try { await task(); }
    catch (error) { toast(readableError(error)); }
    finally { setBusy(null); }
  }
  return {
    busy, guard,
    createBlank: () => guard('blank', async () => open(await create({ workspaceId, timeZone: timeZone() }))),
    startFromTemplate: (template: string) => guard(template, async () => open(await create({ workspaceId, template, timeZone: timeZone() }))),
  };
}

type WorkflowSummary = { id: Id<'workflows'>; name: string; enabled: boolean; problems: number };

/** "Workflow" or "3 workflows", to start a sentence. */
const counted = (count: number) => count === 1 ? 'Workflow' : `${count} workflows`;
const failure = (results: PromiseSettledResult<unknown>[]) => results.find((result) => result.status === 'rejected')?.reason as unknown;
const sentences = (...parts: (string | false)[]) => parts.filter(Boolean).join('. ');

/** Renaming, deleting and turning on or off from the list: one workflow from its menu, or several picked at once. */
function useListActions(workflows: WorkflowSummary[], guard: ReturnType<typeof useStartWorkflow>['guard']) {
  const { workspaceId, toast } = useWorkspace();
  const setEnabled = useMutation(api.workflows.manage.setEnabled);
  const renameMutation = useMutation(api.workflows.manage.rename);
  const remove = useMutation(api.workflows.manage.remove);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<WorkflowSummary | null>(null);
  const [deleting, setDeleting] = useState<WorkflowSummary[] | null>(null);
  const chosen = workflows.filter(({ id }) => picked.has(id));
  const stopPicking = () => { setPicking(false); setPicked(new Set()); };

  // Esc leaves picking, unless a dialog is open: there it closes the dialog.
  useEffect(() => {
    if (!picking || deleting) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setPicking(false); setPicked(new Set()); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [picking, deleting]);

  async function turn(targets: WorkflowSummary[], enabled: boolean) {
    const ready = enabled ? targets.filter(({ problems }) => !problems) : targets;
    const blocked = targets.filter((workflow) => !ready.includes(workflow));
    const results = await Promise.allSettled(ready.map(({ id }) => setEnabled({ workspaceId, id, enabled })));
    const done = results.filter(({ status }) => status === 'fulfilled').length;
    const error = failure(results);
    toast(sentences(
      done > 0 && `${counted(done)} turned ${enabled ? 'on' : 'off'}`,
      blocked.length > 0 && `Fix the problems in ${blocked.length === 1 ? `“${blocked[0].name}”` : `${blocked.length} workflows`} first`,
      Boolean(error) && readableError(error),
    ));
  }

  return {
    picking, picked: chosen.length, renaming, deleting,
    isPicked: (id: string) => picked.has(id),
    startPicking: (id: string) => { setPicking(true); setPicked(new Set([id])); },
    stopPicking,
    pick: (id: string, on: boolean) => setPicked((current) => {
      const next = new Set(current);
      if (on) next.add(id); else next.delete(id);
      return next;
    }),
    pickAll: (all: boolean) => setPicked(new Set(all ? workflows.map(({ id }) => id) : [])),
    canTurnOn: chosen.some(({ enabled }) => !enabled),
    canTurnOff: chosen.some(({ enabled }) => enabled),
    turnPicked: (enabled: boolean) => guard('picked', () => turn(chosen.filter((workflow) => workflow.enabled !== enabled), enabled)),
    askRename: (workflow: WorkflowSummary) => setRenaming(workflow),
    cancelRename: () => setRenaming(null),
    rename: (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!renaming) return;
      const name = String(new FormData(event.currentTarget).get('name') ?? '');
      void guard('rename', async () => {
        await renameMutation({ workspaceId, id: renaming.id, name });
        setRenaming(null);
        toast('Workflow renamed');
      });
    },
    askDelete: (targets: WorkflowSummary[]) => setDeleting(targets),
    askDeletePicked: () => setDeleting(chosen),
    cancelDelete: () => setDeleting(null),
    confirmDelete: () => guard('delete', async () => {
      const targets = deleting ?? [];
      const results = await Promise.allSettled(targets.map(({ id }) => remove({ workspaceId, id })));
      const done = results.filter(({ status }) => status === 'fulfilled').length;
      const error = failure(results);
      setDeleting(null);
      if (done) stopPicking();
      toast(sentences(done > 0 && `${counted(done)} deleted`, Boolean(error) && readableError(error)));
    }),
  };
}

/** The Workflows page: the workspace's workflows, what runs wait on you for, and links to runs and templates. */
export function useWorkflowsPage() {
  const { workspaceId, snapshot, toast } = useWorkspace();
  const prepare = useMutation(api.workflows.manage.prepare);
  const setEnabled = useMutation(api.workflows.manage.setEnabled);
  // The cards count the last 7 days of runs, from the start of this hour.
  const since = Math.floor(Date.now() / hour) * hour - 7 * 24 * hour;
  const workflows = useQuery(api.workflows.manage.list, { workspaceId, since });
  const pending = useQuery(api.workflows.runs.pending, { workspaceId });
  const start = useStartWorkflow();
  const list = useListActions(workflows ?? [], start.guard);

  // Notification settings from before workflows become workflows the first time anyone looks.
  useEffect(() => { void prepare({ workspaceId }).catch(() => undefined); }, [prepare, workspaceId]);

  return {
    workflows, pending, busy: start.busy, paused: Boolean(snapshot.settings.workflowsPaused), list,
    featured: featuredIds.flatMap((id) => { const template = findTemplate(id); return template ? [withSteps(template)] : []; }),
    href: (id: string) => workspaceHref(workflowRoutes.editor(id), workspaceId),
    templatesHref: workspaceHref(workflowRoutes.templates, workspaceId),
    settingsHref: workspaceHref(workflowRoutes.settings, workspaceId),
    createBlank: start.createBlank, startFromTemplate: start.startFromTemplate,
    toggle: (id: Id<'workflows'>, enabled: boolean) => start.guard(id, async () => {
      await setEnabled({ workspaceId, id, enabled });
      toast(enabled ? 'Workflow turned on' : 'Workflow turned off');
    }),
    waiting: useWaitingActions(workspaceId),
  };
}

/** The Templates page: every template, by group. */
export function useTemplatesPage() {
  const start = useStartWorkflow();
  return {
    busy: start.busy, startFromTemplate: start.startFromTemplate, createBlank: start.createBlank,
    groups: templateGroups.map((group) => ({ group, templates: workflowTemplates.filter((template) => template.group === group).map(withSteps) }))
      .filter(({ templates }) => templates.length),
  };
}
