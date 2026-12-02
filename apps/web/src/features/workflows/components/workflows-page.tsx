import { Link } from 'react-router';
import {
  Button, Callout, Checkbox, Empty, Field, Form, FormActions, Hint, Icon, IconButton, Input, Menu, MenuContent, MenuItem, MenuPortal,
  MenuSeparator, MenuTrigger, Modal, PageHeader, RunBadge, SelectionBar, StepChain, Switch, TemplateCard,
} from '@reno/ui';
import { fullWhenOf, untilOf, whenOf } from '@/lib/format';
import { chainOf } from '../nodes/registry';
import { runStatuses } from '../hooks/use-runs-table';
import { useWorkflowsPage } from '../hooks/use-workflows-page';
import type { WaitingEntry } from '../hooks/use-runs';
import { WaitingButtons, waitingTitle } from './pending-changes';
import { WorkflowListSkeleton } from './skeletons';

/** "A workflow is asking you something", "2 changes are waiting to happen", or both. */
function waitingHeading(entries: WaitingEntry[]) {
  const questions = entries.filter((entry) => entry.kind === 'approval').length;
  const changes = entries.length - questions;
  return [
    questions ? (questions === 1 ? 'A workflow is asking you something' : `Workflows are asking you ${questions} things`) : '',
    changes ? (changes === 1 ? 'a change is waiting to happen' : `${changes} changes are waiting to happen`) : '',
  ].filter(Boolean).join(', and ').replace(/^a/, 'A');
}

type Page = ReturnType<typeof useWorkflowsPage>;
type Workflow = NonNullable<Page['workflows']>[number];

const menuClass = 'z-50 min-w-44 rounded-(--radius-frame) border border-line bg-panel p-1 text-ink shadow-(--shadow)';

function RowMenu({ page, workflow }: { page: Page; workflow: Workflow }) {
  return <Menu>
    <MenuTrigger asChild><IconButton icon="moreHorizontal" label={`More actions for ${workflow.name}`}/></MenuTrigger>
    <MenuPortal><MenuContent align="end" sideOffset={5} collisionPadding={8} className={menuClass}>
      <MenuItem className="uiSelectItem" asChild><Link to={page.href(workflow.id)}><Icon name="workflow" size={14}/>Edit</Link></MenuItem>
      <MenuItem className="uiSelectItem" onSelect={() => page.list.askRename(workflow)}><Icon name="edit" size={14}/>Rename…</MenuItem>
      <MenuItem className="uiSelectItem" onSelect={() => page.list.startPicking(workflow.id)}><Icon name="select" size={14}/>Select</MenuItem>
      <MenuSeparator className="my-1 border-t border-line"/>
      <MenuItem className="uiSelectItem text-bad" onSelect={() => page.list.askDelete([workflow])}><Icon name="trash" size={14}/>Delete…</MenuItem>
    </MenuContent></MenuPortal>
  </Menu>;
}

/** The last run and 7-day run counters ("12 runs · 1 failed · 14m ago"). */
function LastRun({ workflow }: { workflow: Workflow }) {
  const run = workflow.lastRun;
  const stats = workflow.recentRuns;
  if (!run && !stats?.total) return <span className="text-ink-3">Never</span>;
  return <span className="flex flex-wrap items-center gap-x-(--space-3) gap-y-1">
    {run && <RunBadge state={run.status} label={runStatuses.find(({ value }) => value === run.status)!.label}/>}
    {stats && stats.total > 0 && <Hint label="Runs in the last 7 days">
      <span data-raise className="text-ink-2 tabular-nums">
        {stats.total}{stats.more ? '+' : ''} {stats.total === 1 ? 'run' : 'runs'}
        {stats.failed > 0 && <span className="text-bad"> · {stats.failed} failed</span>}
      </span>
    </Hint>}
    {run && <Hint label={fullWhenOf(run.at)}><time data-raise className="text-ink-3" dateTime={new Date(run.at).toISOString()}>{whenOf(run.at)}</time></Hint>}
  </span>;
}

/**
 * Your workflows as cards, like Templates: the whole card opens its workflow; its switch turns it on or off, and its
 * menu renames or deletes it, or starts picking several to turn on, off or delete at once.
 */
function WorkflowList({ page, workflows }: { page: Page; workflows: Workflow[] }) {
  const { list } = page;
  return <>
    <ul className="wfTemplates" aria-label="Workflows">
      {workflows.map((workflow) => {
        const picked = list.picking && list.isPicked(workflow.id);
        return <li key={workflow.id} className="wfCard" data-off={workflow.enabled ? undefined : ''} data-picked={picked ? '' : undefined}>
          <div className="wfCardTop">
            {list.picking
              ? <span data-raise className="flex"><Checkbox checked={picked} onChange={(on) => list.pick(workflow.id, on)} label={`Select ${workflow.name}`}/></span>
              : <StepChain steps={chainOf(workflow.steps)} label={`${workflow.steps.length} steps`}/>}
            <span data-raise className="wfCardTools">
              <Switch label={`Turn ${workflow.name} ${workflow.enabled ? 'off' : 'on'}`} checked={workflow.enabled}
                disabled={list.picking || page.busy === workflow.id} onChange={(enabled) => void page.toggle(workflow.id, enabled)}/>
              {/* Hidden while picking, but keeping its place, so the switch doesn't move. */}
              <span className={list.picking ? 'invisible' : 'contents'} aria-hidden={list.picking || undefined}><RowMenu page={page} workflow={workflow}/></span>
            </span>
          </div>
          {/* While picking several, the card picks; otherwise it opens the workflow. */}
          <Link className="wfCardTitle" to={page.href(workflow.id)}
            onClick={(event) => { if (!list.picking) return; event.preventDefault(); list.pick(workflow.id, !picked); }}>{workflow.name}</Link>
          <div className="wfCardFoot">
            {workflow.problems > 0
              ? <span className="text-warn">{workflow.problems === 1 ? '1 thing to fix' : `${workflow.problems} things to fix`}</span>
              : <LastRun workflow={workflow}/>}
          </div>
        </li>;
      })}
    </ul>
    {list.picking && <SelectionBar count={list.picked} total={workflows.length} onAll={list.pickAll} onClose={list.stopPicking}>
      <Button variant="ghost" size="sm" disabled={!list.canTurnOn || page.busy === 'picked'} onClick={() => void list.turnPicked(true)}>Turn on</Button>
      <Button variant="ghost" size="sm" disabled={!list.canTurnOff || page.busy === 'picked'} onClick={() => void list.turnPicked(false)}>Turn off</Button>
      <Button variant="ghost" size="sm" className="text-bad" disabled={!list.picked} onClick={list.askDeletePicked}><Icon name="trash" size={14}/>Delete</Button>
    </SelectionBar>}

    {list.renaming && <Modal open onOpenChange={(open) => { if (!open) list.cancelRename(); }} title="Rename workflow"
      description="The new name shows here, in the editor and in run history."
      onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement).querySelector('input')?.select(); }}>
      <Form onSubmit={list.rename}>
        <Field label="Name" required><Input name="name" defaultValue={list.renaming.name} maxLength={80}/></Field>
        <FormActions><Button onClick={list.cancelRename}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={page.busy === 'rename'}>Save</Button></FormActions>
      </Form>
    </Modal>}

    {list.deleting && <Modal open onOpenChange={(open) => { if (!open) list.cancelDelete(); }}
      title={list.deleting.length === 1 ? `Delete “${list.deleting[0].name}”?` : `Delete ${list.deleting.length} workflows?`}
      description={`${list.deleting.length === 1 ? 'Its' : 'Their'} runs are deleted too, and changes still waiting in a cancel window are canceled. This can’t be undone.`}>
      <FormActions><Button onClick={list.cancelDelete}>Cancel</Button>
        <Button variant="danger" disabled={page.busy === 'delete'} onClick={() => void list.confirmDelete()}>
          {list.deleting.length === 1 ? 'Delete workflow' : `Delete ${list.deleting.length} workflows`}</Button></FormActions>
    </Modal>}
  </>;
}

/** The Workflows page: your workflows, and what they wait on you for. Runs have their own page. */
export function WorkflowsPage() {
  const page = useWorkflowsPage();
  const { workflows } = page;
  const waiting = (page.pending ?? []).flatMap((run) => run.waiting.map((entry) => ({ run, entry })));
  return <>
    <PageHeader title="Workflows" description="What Reno does when something happens."
      action={<div className="flex shrink-0 gap-(--space-2)">
        <Button asChild><Link to={page.templatesHref}><Icon name="templates" size={14}/>Templates</Link></Button>
        <Button variant="primary" disabled={page.busy === 'blank'} onClick={page.createBlank}><Icon name="plus" size={14}/>New workflow</Button>
      </div>}/>

    {waiting.length > 0 && <Callout tone="warn" title={waitingHeading(waiting.map(({ entry }) => entry))} className="mb-(--space-8)">
      <div className="grid gap-3">
        {waiting.map(({ run, entry }) => <div key={`${run.id}:${entry.nodeId}`} className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="min-w-0">{waitingTitle(entry)} <span className="text-ink-3">· {run.workflowName}{entry.kind === 'approval' ? ` · no answer ${untilOf(entry.until)}` : ''}</span></span>
          <WaitingButtons entry={entry} busy={page.waiting.busy} onCancel={() => page.waiting.cancel(run.id, entry.nodeId)}
            onAnswer={(approve) => page.waiting.answer(run.id, entry.nodeId, approve)}/>
        </div>)}
      </div>
    </Callout>}

    {page.paused && <Callout tone="warn" title="Workflows are paused" className="mb-(--space-8)">
      <div className="grid justify-items-start gap-2"><span>No workflow starts until you resume them.</span>
        <Button size="sm" asChild><Link to={page.settingsHref}>Open Automation settings</Link></Button></div>
    </Callout>}

    {workflows === undefined ? <WorkflowListSkeleton/>
      : workflows.length === 0 ? <div className="grid gap-(--space-6)">
        <div className="wfList"><Empty icon="workflow" title="No workflows yet"
          action={<Button variant="primary" disabled={page.busy === 'blank'} onClick={page.createBlank}><Icon name="plus" size={14}/>New workflow</Button>}>
          Start from a template, or build your own from a trigger and steps.
        </Empty></div>
        <section className="wfSection mt-0" aria-labelledby="featured-title">
          <header><h2 id="featured-title">Popular templates</h2><Link className="text-sm text-brand" to={page.templatesHref}>See all templates</Link></header>
          <div className="wfTemplates">
            {page.featured.map((template) => <TemplateCard key={template.id} title={template.name} description={template.description}
              chain={<StepChain steps={chainOf(template.steps)} label={`${template.steps.length} steps`}/>} action="Use template"
              disabled={page.busy === template.id} onClick={() => void page.startFromTemplate(template.id)}/>)}
          </div>
        </section>
      </div>
        : <WorkflowList page={page} workflows={workflows}/>}

  </>;
}
