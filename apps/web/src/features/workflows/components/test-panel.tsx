import { Button, Callout, Chip, Icon, IconButton, type Tone } from '@reno/ui';
import type { Id } from '@/lib/convex';
import { whenOf } from '@/lib/format';
import { ChoiceField } from '../nodes/fields';
import { nodeLabel } from '../nodes/registry';
import { useTestRun, type TestAnswer, type TestResult } from '../hooks/use-test-run';
import { EventListSkeleton } from './skeletons';

const stepTone: Record<TestResult['steps'][number]['status'], { tone: Tone; label: string }> = {
  done: { tone: 'ok', label: 'Would run' }, skipped: { tone: 'outline', label: 'Would skip' },
  failed: { tone: 'bad', label: 'Would fail' }, waiting: { tone: 'warn', label: 'Would wait' },
};

/** A dry run on a recent event: what each step would do, and the messages it would send. Nothing happens for real. */
export function TestPanel({ workflowId, onClose }: { workflowId: Id<'workflows'>; onClose: () => void }) {
  const test = useTestRun(workflowId);
  const { candidates, result } = test;
  return <aside className="wfDrawer wfSidePanel" aria-label="Dry run">
    <div className="wfDrawerHead">
      <h2><Icon name="play" size={15}/>Dry run</h2>
      <IconButton icon="x" label="Close" onClick={onClose}/>
    </div>
    <div className="wfDrawerBody uiScroll grid content-start gap-(--space-6) p-(--space-6)">
      <p className="text-sm text-ink-3">Runs the steps on a recent event, as they are now in the editor. Nothing is sent, changed or saved, and waits are skipped.</p>
      <section className="grid gap-(--space-2)" aria-label="Pick an event">
        <h3 className="text-sm font-semibold">Run it on</h3>
        {candidates === undefined ? <EventListSkeleton/>
          : candidates.length === 0 ? <Callout size="sm">Nothing recent fits this trigger yet. Once agents do something it covers, it shows up here.</Callout>
            : <div className="wfCandidates uiScroll" role="radiogroup" aria-label="Recent events">
              {candidates.map((candidate, index) => <Button key={index} variant="ghost" role="radio" aria-checked={test.picked === index}
                className="wfCandidate" onClick={() => test.pick(index)}>
                <span className="wfCandidateMain">{candidate.title}</span>
                <span className="wfCandidateSub">{[candidate.detail, whenOf(candidate.at)].filter(Boolean).join(' · ')}
                  {!candidate.matches && <> · <span className="text-warn">the trigger wouldn’t start for this one</span></>}</span>
              </Button>)}
            </div>}
      </section>
      {test.asks && <ChoiceField label="When it asks you" value={test.answer} onChange={(answer: TestAnswer) => test.setAnswer(answer)}
        description="“Ask me first” takes this answer in the dry run." options={[
          { value: 'approved', label: 'Approve' }, { value: 'declined', label: 'Decline' }, { value: 'expired', label: 'Don’t answer' },
        ]}/>}
      <Button variant="primary" className="justify-self-start" disabled={!candidates?.length || test.running} onClick={() => void test.start()}>
        <Icon name="play" size={13}/>{test.running ? 'Running…' : result ? 'Run again' : 'Start the dry run'}
      </Button>

      {result && <section className="grid gap-(--space-4)" aria-label="Dry run result" aria-live="polite">
        <div className="grid gap-1">
          <h3 className="text-sm font-semibold">{result.steps.length ? 'What would happen' : 'Nothing would run'}</h3>
          <p className="text-sm text-ink-3">On {result.title}.{result.outcome === 'failed' ? ' A step would fail: fix it before turning the workflow on.' : ''}</p>
        </div>
        {result.steps.length === 0 && <Callout size="sm">No step after the trigger would run for this event.</Callout>}
        <ol className="wfTestSteps">
          {result.steps.map((step, index) => {
            const node = test.labelOf(step.nodeId);
            return <li key={`${step.nodeId}-${index}`} className="grid gap-(--space-2)">
              <div className="flex flex-wrap items-center gap-(--space-2)">
                <Chip tone={stepTone[step.status].tone}>{stepTone[step.status].label}</Chip>
                <strong className="text-sm">{node ? nodeLabel(node) : 'A removed step'}</strong>
              </div>
              <p className="text-sm text-ink-2">{step.summary}</p>
              {step.preview && <div className="wfPreview" aria-label="Message it would send">{step.preview.split('\n').map((line, at) => <p key={at}>{line || ' '}</p>)}</div>}
            </li>;
          })}
        </ol>
      </section>}
    </div>
  </aside>;
}
