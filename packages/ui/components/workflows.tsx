import { useId, type ReactNode } from 'react';
import { Button, Hint, IconButton } from '../primitives/button';
import { Icon, Logo, type IconName } from '../primitives/icon';
import { Checkbox } from '../primitives/inputs';
import { CheckboxOption, Popover, PopoverClose, PopoverContent, PopoverPortal, PopoverTrigger } from '../primitives/overlays';

/** A step's look: a provider logo, or an icon tinted by what kind of step it is. */
export type StepGlyph = { icon: IconName } | { logo: string };
export type StepTone = 'trigger' | 'logic' | 'evidence' | 'action' | 'danger';

export function WorkflowGlyph({ glyph, tone, size = 'md' }: { glyph: StepGlyph; tone: StepTone; size?: 'sm' | 'md' | 'lg' }) {
  const pixels = size === 'sm' ? 13 : size === 'md' ? 17 : 24;
  return <span className="wfGlyph" data-tone={tone} data-size={size} aria-hidden="true">
    {'logo' in glyph ? <Logo name={glyph.logo} size={pixels}/> : <Icon name={glyph.icon} size={pixels}/>}
  </span>;
}

/** The steps of a workflow as a row of small glyphs, for lists and templates. */
export function StepChain({ steps, max = 5, label }: { steps: { glyph: StepGlyph; tone: StepTone; label: string }[]; max?: number; label: string }) {
  const shown = steps.slice(0, max);
  return <span className="wfChain" role="img" aria-label={label}>
    {shown.map((step, index) => <span key={index} className="wfChainStep">
      {index > 0 && <span className="wfChainLine" aria-hidden="true"/>}
      <Hint label={step.label}><span className="wfChainBox"><WorkflowGlyph glyph={step.glyph} tone={step.tone} size="sm"/></span></Hint>
    </span>)}
    {steps.length > max && <span className="wfChainMore">+{steps.length - max}</span>}
  </span>;
}

export function TemplateCard({ title, description, group, chain, action, onClick, disabled }: {
  title: string; description: string; group?: string; chain: ReactNode; action: string; onClick: () => void; disabled?: boolean;
}) {
  return <Button variant="ghost" className="wfTemplate" onClick={onClick} disabled={disabled} aria-label={`${title}. ${action}`}>
    <span className="wfTemplateTop">{chain}{group && <span className="wfTemplateGroup">{group}</span>}</span>
    <strong>{title}</strong>
    <span className="wfTemplateText">{description}</span>
    <span className="wfTemplateAction">{action}</span>
  </Button>;
}

export type Choice = { value: string; label: string; detail?: string; logo?: string; icon?: IconName };

/** Pick any number of options. An empty choice reads as `emptyLabel` (usually "Any"). */
export function MultiSelect({ label, emptyLabel, options, value, onChange, disabled }: {
  label: string; emptyLabel: string; options: Choice[]; value: string[]; onChange: (value: string[]) => void; disabled?: boolean;
}) {
  const chosen = options.filter((option) => value.includes(option.value));
  const summary = !chosen.length ? emptyLabel : chosen.length <= 2 ? chosen.map((option) => option.label).join(', ') : `${chosen[0].label} +${chosen.length - 1}`;
  return <Popover>
    <PopoverTrigger asChild>
      <Button className="wfMultiSelect" disabled={disabled} aria-label={`${label}: ${summary}`}>
        <span className={chosen.length ? 'truncate' : 'truncate text-ink-3'}>{summary}</span><Icon name="down" size={12}/>
      </Button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent aria-label={label} align="start" sideOffset={5} collisionPadding={8} className="wfPopover">
        <div className="wfPopoverList">
          {options.map((option) => <CheckboxOption key={option.value} label={option.label} detail={option.detail}
            checked={value.includes(option.value)}
            icon={option.logo ? <Logo name={option.logo} size={14}/> : option.icon ? <Icon name={option.icon} size={14}/> : null}
            onChange={(checked) => onChange(checked ? [...value, option.value] : value.filter((item) => item !== option.value))}/>)}
        </div>
        <div className="wfPopoverFooter">
          <Button variant="ghost" size="sm" disabled={!value.length} onClick={() => onChange([])}>Clear</Button>
          <PopoverClose asChild><Button variant="ghost" size="sm">Done</Button></PopoverClose>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </Popover>;
}

export type RunState = 'running' | 'waiting' | 'succeeded' | 'failed' | 'canceled' | 'skipped' | 'done';
const runIcons: Record<RunState, IconName> = {
  running: 'clock', waiting: 'wait', succeeded: 'good', done: 'good', failed: 'bad', canceled: 'x', skipped: 'moreHorizontal',
};

export function RunStatusIcon({ state, label }: { state: RunState; label: string }) {
  return <span className="wfRunIcon" data-state={state} role="img" aria-label={label}><Icon name={runIcons[state]} size={15}/></span>;
}

export type RowSelection = { checked: boolean; onChange: (checked: boolean) => void; label: string };

/**
 * A row in a list of workflows or runs: a main part that opens it, and controls beside it.
 * With `selection`, the row picks it instead: a checkbox in front, and a click anywhere on the row toggles it.
 */
export function WorkflowRow({ children, controls, selection }: { children: ReactNode; controls?: ReactNode; selection?: RowSelection }) {
  const id = useId();
  const end = controls && <div className="wfRowControls">{controls}</div>;
  if (!selection) return <div className="wfRow">{children}{end}</div>;
  return <label className="wfRow" htmlFor={id} data-selectable="" data-selected={selection.checked || undefined}>
    <Checkbox id={id} checked={selection.checked} onChange={selection.onChange} label={selection.label}/>
    {children}{end}
  </label>;
}

/** The bar shown while picking rows: how many are picked, a box for all of them, and what to do with them. */
export function SelectionBar({ count, total, onAll, onClose, children }: {
  count: number; total: number; onAll: (all: boolean) => void; onClose: () => void; children: ReactNode;
}) {
  return <div className="wfSelectionBar" role="toolbar" aria-label="Selected workflows">
    <Checkbox checked={count === 0 ? false : count === total ? true : 'indeterminate'} label={count === total ? 'Select none' : 'Select all'}
      onChange={() => onAll(count !== total)}/>
    <span className="wfSelectionCount" aria-live="polite">{count ? `${count} selected` : 'Select workflows'}</span>
    <span className="wfSelectionActions">{children}</span>
    <IconButton icon="x" label="Stop selecting" onClick={onClose}/>
  </div>;
}
