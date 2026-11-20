import { useEffect, useState } from 'react';
import { useMutation, useQuery } from 'convex/react';
import { useNavigate } from 'react-router';
import { findTemplate, templateGroups, workflowTemplates, type WorkflowTemplate } from '@reno/core';
import { api, type Id } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import { workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { useWaitingActions } from './use-runs';

const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** The templates shown when a workspace has no workflows yet: the first steps most people take. */
const featuredIds = ['claim-false-dm', 'ask-before-deleting', 'daily-digest'];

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

/** The Workflows page: the workspace's workflows, what runs wait on you for, and links to runs and templates. */
export function useWorkflowsPage() {
  const { workspaceId, snapshot, toast } = useWorkspace();
  const prepare = useMutation(api.workflows.manage.prepare);
  const setEnabled = useMutation(api.workflows.manage.setEnabled);
  const workflows = useQuery(api.workflows.manage.list, { workspaceId });
  const pending = useQuery(api.workflows.runs.pending, { workspaceId });
  const start = useStartWorkflow();

  // Notification settings from before workflows become workflows the first time anyone looks.
  useEffect(() => { void prepare({ workspaceId }).catch(() => undefined); }, [prepare, workspaceId]);

  return {
    workflows, pending, busy: start.busy, paused: Boolean(snapshot.settings.workflowsPaused),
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
