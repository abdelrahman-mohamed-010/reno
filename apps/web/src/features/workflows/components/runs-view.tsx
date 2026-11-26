import { Link } from 'react-router';
import { Button, Callout, Chip, Empty, Icon, RunBadge, WorkflowGlyph, type RunState, type Tone } from '@reno/ui';
import { workflowNode, type WorkflowNode } from '@reno/core';
import type { Id } from '@/lib/convex';
import { untilOf, whenOf } from '@/lib/format';
import { entryOf, nodeLabel, toneOf } from '../nodes/registry';
import { useRunDetail } from '../hooks/use-runs';
import { useRunsTable } from '../hooks/use-runs-table';
import { RunsFilters, RunsTable, runBadge, runTook } from './runs-table';
import { WaitingButtons, waitingText, waitingTitle } from './pending-changes';
import { RunDetailSkeleton } from './skeletons';

export function RunsList({ workflowId }: { workflowId: Id<'workflows'> }) {
  const table = useRunsTable({ workflowId });
  return <div className="wfRuns">
    <header><h1 className="text-[length:var(--text-title)] font-semibold">Runs</h1>
      <p className="mt-1 text-ink-3">Each time this workflow ran, newest first. Open one to see what each step did.</p></header>
    <RunsFilters table={table} showWorkflow={false}/>
    <RunsTable table={table} showWorkflow={false} empty="When its trigger happens, each run shows up here."/>
  </div>;
}

/** A step's state as a quiet chip. Steps that simply finished don't get one: the timeline itself says they ran. */
const stepChip: Partial<Record<RunState, { tone: Tone; label: string }>> = {
  waiting: { tone: 'warn', label: 'Waiting' }, failed: { tone: 'bad', label: 'Failed' }, skipped: { tone: 'mute', label: 'Skipped' },
  canceled: { tone: 'mute', label: 'Canceled' }, running: { tone: 'brand', label: 'Running' },
};

/** One step on the run's timeline: its icon on the rail, what it did, and when. */
function TimelineStep({ node, title, summary, state, at }: { node?: WorkflowNode; title: string; summary: string; state: RunState; at: number }) {
  const chip = stepChip[state];
  return <li className="wfTimelineItem" data-state={state}>
    <span className="wfTimelineRail">{node ? <WorkflowGlyph glyph={entryOf(node.type).glyph} tone={toneOf(node.type)} size="md"/> : <span className="wfTimelineDot"/>}</span>
    <div className="wfTimelineBody">
      <div className="wfTimelineTop">
        <strong>{title}</strong>
        {chip && <Chip tone={chip.tone}>{chip.label}</Chip>}
        <time dateTime={new Date(at).toISOString()}>{whenOf(at)}</time>
      </div>
      <p>{summary}</p>
    </div>
  </li>;
}

export function RunDetail({ workflowId, runId }: { workflowId: Id<'workflows'>; runId: Id<'workflowRuns'> }) {
  const page = useRunDetail(workflowId, runId);
  const { detail } = page;
  if (detail === undefined) return <RunDetailSkeleton/>;
  if (detail === null) return <div className="wfRuns"><Empty icon="clock" title="Run unavailable">It may have been removed after 15 days.</Empty></div>;
  const { run, steps } = detail;
  const nodes = new Map(detail.definition.nodes.flatMap((raw) => { const parsed = workflowNode.safeParse(raw); return parsed.success ? [[parsed.data.id, parsed.data] as const] : []; }));
  const trigger = [...nodes.values()].find((node) => node.type.startsWith('trigger.'));
  const label = (node?: WorkflowNode) => node ? nodeLabel(node) : 'A removed step';
  const badge = runBadge(run);
  const took = runTook(run);
  return <div className="wfRuns">
    <Button asChild size="sm" variant="ghost" className="justify-self-start"><Link to={page.backHref}><Icon name="arrowLeft" size={14}/>All runs</Link></Button>

    <header className="wfRunHead">
      <div className="grid min-w-0 gap-(--space-3)">
        <h1>{run.title}</h1>
        <div className="wfRunMeta">
          <RunBadge state={badge.state} label={badge.label}/>
          <span>Started {whenOf(run.at)}</span>
          {took !== '—' && <span>Took {took}</span>}
        </div>
        {run.note && <p className="text-sm text-ink-3">{run.note}</p>}
      </div>
      <div className="wfRunActions">
        {run.actionId && <Button asChild size="sm"><Link to={page.actionHref(run.actionId)}><Icon name="inbox" size={14}/>Open the item in the inbox</Link></Button>}
        <Button asChild size="sm"><Link to={page.canvasHref}><Icon name="workflow" size={14}/>Show on the canvas</Link></Button>
      </div>
    </header>

    {run.waiting.map((entry) => <Callout key={entry.nodeId} tone="warn" title={waitingTitle(entry)}>
      <div className="grid justify-items-start gap-3">
        <span>{waitingText(entry, run.workflowName)}</span>
        <WaitingButtons entry={entry} busy={page.waiting.busy} onCancel={() => page.waiting.cancel(run.id, entry.nodeId)}
          onAnswer={(approve) => page.waiting.answer(run.id, entry.nodeId, approve)}/>
      </div>
    </Callout>)}
    {run.status === 'running' && <div>
      <Button disabled={page.busy} onClick={() => void page.stop()}>Stop this run</Button>
    </div>}

    {run.changes.length > 0 && <section className="grid gap-3" aria-label="Changes this run made">
      <h2 className="wfRunSection">Changes it made</h2>
      {run.changes.map((change, index) => <div key={`${change.nodeId}-${change.at}`} className="wfChange">
        <strong>{change.label}</strong>
        <span className="text-sm text-ink-3">{whenOf(change.at)}{change.url && <> · <a className="text-brand" href={change.url} target="_blank" rel="noreferrer">See it</a></>}</span>
        {change.restore?.kind === 'reopen_pr' && (change.restore.done
          ? <span className="text-sm text-ink-3">Reopened {whenOf(change.restore.done)}.</span>
          : <Button className="justify-self-start" disabled={page.busy} onClick={() => void page.reopen(index)}>Reopen #{change.restore.pr}</Button>)}
        {change.restore?.kind === 'linear_trash' && <span className="text-sm">
          Linear keeps trashed issues for 30 days. Restore {change.restore.issue} from your team’s Recently deleted issues in Linear.</span>}
        {change.restore?.kind === 'copy' && <>
          <span className="text-sm">GitHub and Linear don’t keep deleted comments, so this can’t be undone. Here is what it said:</span>
          <pre>{change.restore.text}</pre>
          <Button className="justify-self-start" size="sm" disabled={page.busy} onClick={() => void page.copy(change.restore?.kind === 'copy' ? change.restore.text : '')}>
            <Icon name="copy" size={13}/>Copy the text</Button>
        </>}
      </div>)}
    </section>}

    <section className="grid gap-(--space-5)" aria-labelledby="run-steps">
      <h2 id="run-steps" className="wfRunSection">Steps</h2>
      <ol className="wfTimeline">
        {trigger && <TimelineStep node={trigger} title={label(trigger)} summary={run.title} state="done" at={run.at}/>}
        {steps.map((step) => {
          const node = nodes.get(step.nodeId);
          const until = step.until && step.status === 'waiting'
            ? node?.type === 'logic.approval' ? ` Takes “No answer” ${untilOf(step.until)}.` : ` Continues ${untilOf(step.until)}.` : '';
          return <TimelineStep key={step.nodeId} node={node} title={label(node)} summary={`${step.summary}${until}`} state={step.status}
            at={step.finishedAt ?? step.at}/>;
        })}
      </ol>
      {!steps.length && run.status !== 'skipped' && <p className="text-sm text-ink-3">No steps have run yet.</p>}
    </section>
  </div>;
}
