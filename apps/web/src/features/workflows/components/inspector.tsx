import type { ComponentType } from 'react';
import { Button, Callout, Chip, Icon, IconButton, Input, WorkflowGlyph } from '@reno/ui';
import type { NodeSettings, NodeType } from '@reno/core';
import type { FormProps } from '../nodes/types';
import { useInspector } from '../hooks/use-inspector';

export function Inspector({ id, onClose }: { id: string; onClose: () => void }) {
  const view = useInspector(id);
  if (!view) return null;
  const { node, entry, context, notes, problems } = view;
  const Form = entry.Form as ComponentType<FormProps<NodeType>> | undefined;
  return <aside className="wfDrawer" aria-label={`${view.label} settings`}>
    <div className="wfDrawerHead">
      <WorkflowGlyph glyph={entry.glyph} tone={view.tone}/>
      {/* The step's name, edited in place like the workflow's: no label, it reads as the panel's title. */}
      <Input className="wfStepName" aria-label="Step name" value={node.name ?? ''} placeholder={view.defaultLabel} maxLength={80} disabled={view.readOnly}
        onChange={(event) => view.rename(event.currentTarget.value)}/>
      <IconButton icon="x" label="Close step settings" onClick={onClose}/>
    </div>
    <div className="wfDrawerBody uiScroll">
      <div className="wfInspector">
        <p className="wfInspectorIntro">{entry.label === view.label ? entry.description : `${entry.label}. ${entry.description}`}</p>
        {view.risk && <div><Chip tone="bad" icon="alert">{view.risk}</Chip></div>}
        {view.blocked && <Callout tone="warn" size="sm" title={view.blocked}>Steps that need it fail until you connect it in Settings → Integrations.</Callout>}
        {problems.length > 0 && <Callout tone="bad" size="sm" role="status" title="Fix before turning the workflow on">
          <ul className="wfProblems">{problems.map((problem) => <li key={problem}>{problem}</li>)}</ul>
        </Callout>}
        {Form ? <fieldset className="wfFields" disabled={view.readOnly}>
          <legend className="sr-only">{view.label} settings</legend>
          <Form settings={node.settings as NodeSettings<NodeType>} context={context} onChange={view.onChange}/>
        </fieldset> : <p className="text-sm text-ink-3">This step has no settings.</p>}
        {notes.map((note) => <Callout key={note.text} tone={note.tone} size="sm" title={note.title}>{note.text}</Callout>)}
      </div>
    </div>
    {!view.readOnly && <div className="wfDrawerFoot">
      <Button variant="danger" size="sm" onClick={() => { view.remove(); onClose(); }}><Icon name="trash" size={13}/>Delete step</Button>
    </div>}
  </aside>;
}
