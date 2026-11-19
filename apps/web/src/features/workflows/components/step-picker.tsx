import { Button, IconButton, SearchInput, WorkflowGlyph } from '@reno/ui';
import type { AddFrom } from '../hooks/use-canvas';
import { useStepPicker } from '../hooks/use-step-picker';

export function StepPicker({ from, onAdded, onClose }: { from: AddFrom | null; onAdded: (id: string) => void; onClose: () => void }) {
  const picker = useStepPicker({ from, onAdded });
  return <aside className="wfDrawer" aria-label="Add a step">
    <div className="wfDrawerHead">
      <h2>{picker.connecting ? 'Add the next step' : 'Add a step'}</h2>
      <IconButton icon="x" label="Close" onClick={onClose}/>
    </div>
    <div className="wfDrawerSearch">
      <SearchInput label="Search steps" placeholder="Search steps" autoFocus value={picker.query} onChange={(event) => picker.setQuery(event.currentTarget.value)}/>
    </div>
    <div className="wfDrawerBody uiScroll">
      {picker.groups.length ? picker.groups.map((group) => <section key={group.category} aria-label={group.title}>
        <div className="wfPickerGroup">{group.title}</div>
        {group.items.map((item) => <Button key={item.type} variant="ghost" className="wfPickerItem" onClick={() => picker.add(item.type)}>
          <WorkflowGlyph glyph={item.glyph} tone={item.tone}/>
          <span>
            <strong>{item.replaces ? `Use “${item.label}” instead` : item.label}</strong>
            <small>{item.description}</small>
            {item.blocked && <small data-tone="warn">{item.blocked}</small>}
          </span>
        </Button>)}
      </section>) : <p className="p-(--space-6) text-ink-3">No steps match “{picker.query}”.</p>}
    </div>
  </aside>;
}
