import { Link } from 'react-router';
import { Button, Callout, Chip, Empty, Icon, PageHeader, RunBadge, StepChain, Switch, TemplateCard, WorkflowRow } from '@reno/ui';
import { untilOf, whenOf } from '@/lib/format';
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
        : <div className="wfList" aria-label="Workflows">
          {workflows.map((workflow) => <WorkflowRow key={workflow.id} controls={<>
            {workflow.problems > 0 && <Chip tone="warn" icon="alert">{workflow.problems} to fix</Chip>}
            <Switch label={`Turn ${workflow.name} ${workflow.enabled ? 'off' : 'on'}`} checked={workflow.enabled} disabled={page.busy === workflow.id}
              onChange={(enabled) => void page.toggle(workflow.id, enabled)}/>
          </>}>
            <Link className="wfRowMain" to={page.href(workflow.id)}>
              <strong>{workflow.name}</strong>
              <span className="wfRowMeta">
                <StepChain steps={chainOf(workflow.steps)} label={`${workflow.steps.length} steps`}/>
                <span>{workflow.enabled ? 'On' : 'Off'}</span>
                {workflow.lastRun && <span className="flex items-center gap-(--space-2)">· Last run {whenOf(workflow.lastRun.at)}
                  <RunBadge state={workflow.lastRun.status} label={runStatuses.find(({ value }) => value === workflow.lastRun!.status)!.label}/></span>}
              </span>
            </Link>
          </WorkflowRow>)}
        </div>}

  </>;
}
