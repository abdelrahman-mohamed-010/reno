// The workflow canvas's pieces, drawn with Reno's tokens. Only React Flow's structural styles are loaded; every color,
// border and size comes from workflows.css.
import '@xyflow/react/dist/base.css';
import { BaseEdge, Handle, Position, getBezierPath, type EdgeProps } from '@xyflow/react';
import { Hint } from '../primitives/button';
import { Icon } from '../primitives/icon';
import { WorkflowGlyph, type StepGlyph, type StepTone } from './workflows';

export type NodePort = { id: string; label: string; tone?: 'ok' | 'bad' | 'mute' };
export type NodeRunState = 'done' | 'failed' | 'skipped' | 'waiting' | 'running' | 'canceled';

export type NodeCardProps = {
  label: string; sub?: string; glyph: StepGlyph; tone: StepTone; trigger: boolean;
  outputs: NodePort[]; selected: boolean;
  /** What stops this step from running, in plain words. */
  problems: string[];
  /** An integration the step needs, shown as "Connect GitHub to use this". */
  blocked?: string;
  run?: NodeRunState;
  connectable: boolean;
  /** Outputs with nothing connected yet. Each gets a short line ending in "+" that adds the next step there. */
  open?: string[];
  onAdd?: (port: string) => void;
};

/**
 * Where an output sits on the tile's right edge: spread evenly, top to bottom. Set inline because React Flow's own
 * stylesheet puts every handle in the middle, and it isn't in a CSS layer, so it beats any layered rule.
 */
const outputAt = (index: number, count: number) => ({ top: `${((index + 1) / (count + 1)) * 100}%` });

export function NodeCard({ label, sub, glyph, tone, trigger, outputs, selected, problems, blocked, run, connectable, open = [], onAdd }: NodeCardProps) {
  const labelled = outputs.length > 1 || outputs[0]?.id !== 'main';
  return <div className="wfNode" data-trigger={trigger || undefined} data-selected={selected || undefined} data-run={run}
    data-blocked={blocked ? true : undefined} data-ports={outputs.length}>
    <div className="wfTile">
      {trigger && <span className="wfBolt" aria-hidden="true"><Icon name="zap" size={13}/></span>}
      {!trigger && <Handle type="target" position={Position.Left} id="in" className="wfHandle wfIn" isConnectable={connectable} aria-label={`Input of ${label}`}/>}
      <WorkflowGlyph glyph={glyph} tone={tone} size="lg"/>
      {outputs.map((port, index) => <Handle key={port.id} type="source" position={Position.Right} id={port.id} className="wfHandle wfOut"
        style={outputAt(index, outputs.length)} data-tone={port.tone} isConnectable={connectable} aria-label={`${port.label} output of ${label}`}/>)}
      {labelled && outputs.map((port, index) => <span key={port.id} className="wfPortLabel" style={outputAt(index, outputs.length)} data-tone={port.tone}
        aria-hidden="true">{port.label}</span>)}
      {onAdd && outputs.map((port, index) => open.includes(port.id) && <span key={`add:${port.id}`} className="wfStub nodrag nopan"
        style={outputAt(index, outputs.length)} data-labelled={labelled || undefined}>
        <Hint label={labelled ? `Add a step after “${port.label}”` : 'Add the next step'} side="right">
          <button type="button" className="wfStubAdd"
            aria-label={labelled ? `Add a step after ${label}: ${port.label}` : `Add a step after ${label}`}
            onClick={(event) => { event.stopPropagation(); onAdd(port.id); }}><Icon name="plus" size={12}/></button>
        </Hint>
      </span>)}
      {problems.length > 0 && <Hint label={<span className="wfHintList">{problems.map((problem) => <span key={problem}>{problem}</span>)}</span>}>
        <span className="wfBadge" aria-hidden="true">{problems.length}</span>
      </Hint>}
      {run === 'done' && <span className="wfRunMark" aria-hidden="true"><Icon name="check" size={12}/></span>}
    </div>
    <div className="wfLabel">{label}</div>
    {(blocked ?? sub) && <div className="wfSub" data-blocked={blocked ? true : undefined}>{blocked ?? sub}</div>}
  </div>;
}

/** The arrowhead's length and half its width, in canvas pixels. */
const arrowLength = 11;
const arrowHalf = 6;
/** Which way the arrow points for each side of the input: unit steps along and across the arrow. */
const arrowAxis: Record<Position, { along: [number, number]; across: [number, number] }> = {
  [Position.Left]: { along: [1, 0], across: [0, 1] },
  [Position.Right]: { along: [-1, 0], across: [0, 1] },
  [Position.Top]: { along: [0, 1], across: [1, 0] },
  [Position.Bottom]: { along: [0, -1], across: [1, 0] },
};

/**
 * A connection between steps: a curve from an output to the next step's input, ending in a filled arrowhead. The
 * arrow is drawn here, not as an SVG marker, so it takes the line's color when hovered or selected.
 */
export function CanvasEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, selected }: EdgeProps) {
  const { along: [ax, ay], across: [cx, cy] } = arrowAxis[targetPosition];
  // The line stops under the arrow's base, so its end doesn't show through the tip.
  const endX = targetX - ax * (arrowLength - 2);
  const endY = targetY - ay * (arrowLength - 2);
  const [path] = getBezierPath({ sourceX, sourceY, sourcePosition, targetX: endX, targetY: endY, targetPosition, curvature: 0.35 });
  const baseX = targetX - ax * arrowLength;
  const baseY = targetY - ay * arrowLength;
  const head = `M${baseX + cx * arrowHalf},${baseY + cy * arrowHalf} L${targetX},${targetY} L${baseX - cx * arrowHalf},${baseY - cy * arrowHalf} Z`;
  return <>
    <BaseEdge id={id} path={path} className={selected ? 'wfEdge selected' : 'wfEdge'} interactionWidth={20}/>
    <path className="wfEdgeArrow" d={head} aria-hidden="true"/>
  </>;
}
