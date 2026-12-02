import type { CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from './icon';

export type Tone = 'warn' | 'bad' | 'ok' | 'info' | 'mute' | 'brand' | 'merge' | 'outline';
export function Chip({ tone = 'outline', icon, children }: { tone?: Tone; icon?: IconName; children: ReactNode }) {
  return <span className={`uiChip ${tone === 'outline' ? '' : tone}`}>{icon && <Icon name={icon} size={12}/>} {children}</span>;
}
/** A color another tool chose (a Linear label or status), when it's a hex color; otherwise the muted ink. */
const toolColor = (color?: string) => color && /^#[0-9a-f]{3,8}$/i.test(color) ? { '--tool': color } as CSSProperties : undefined;

/** A small dot in a tool's own color, such as a Linear label's. */
export function ColorDot({ color }: { color?: string }) {
  return <span className="uiColorDot" aria-hidden="true" style={toolColor(color)}/>;
}

export type StatusKind = 'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled';
/**
 * An issue's status the way Linear draws it: dashed (backlog), empty (to do), half full (started), checked, crossed out.
 * Not-started statuses are Linear's pale greys, so they take the app's own quiet ink to show on light and dark.
 */
export function StatusGlyph({ kind, color }: { kind: StatusKind; color?: string }) {
  return <svg className="uiStatusGlyph" style={toolColor(kind === 'backlog' || kind === 'unstarted' ? undefined : color)} width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    {kind === 'completed' || kind === 'canceled'
      ? <><circle cx="7" cy="7" r="6" fill="var(--tool, var(--ink-3))"/>
        <path d={kind === 'completed' ? 'M4.4 7.2 6.2 9 9.6 5.3' : 'M5 5l4 4M9 5l-4 4'} fill="none" stroke="var(--panel)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/></>
      : <><circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--tool, var(--ink-3))" strokeWidth="1.5" strokeDasharray={kind === 'backlog' ? '2 1.6' : undefined}/>
        {kind === 'started' && <path d="M7 3.5a3.5 3.5 0 0 1 0 7z" fill="var(--tool, var(--ink-3))"/>}</>}
  </svg>;
}

/**
 * An issue’s priority the way Linear draws it: bars for High (3), Medium (2) and Low (1), a filled ! for Urgent, and three
 * dashes for No priority (0).
 */
export function PriorityGlyph({ level }: { level: 0 | 1 | 2 | 3 | 4 }) {
  if (level === 0) return <svg className="uiPriorityGlyph" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    {[1.5, 5.5, 9.5].map((x) => <rect key={x} x={x} y="6.25" width="3" height="1.5" rx=".75" fill="currentColor"/>)}
  </svg>;
  if (level === 1) return <svg className="uiPriorityGlyph" data-urgent="" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <rect x="1" y="1" width="12" height="12" rx="3" fill="currentColor"/>
    <path d="M7 4v3.6" stroke="var(--panel)" strokeWidth="1.6" strokeLinecap="round"/><circle cx="7" cy="10" r=".9" fill="var(--panel)"/>
  </svg>;
  const filled = 5 - level;
  return <svg className="uiPriorityGlyph" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    {[0, 1, 2].map((bar) => <rect key={bar} x={1.5 + bar * 4} y={9 - bar * 3} width="3" height={4 + bar * 3} rx="1"
      fill={bar < filled ? 'currentColor' : 'var(--ink-4)'}/>)}
  </svg>;
}

/** A Linear project’s mark: a box in the project’s color, or the quiet ink without one. */
export function ProjectGlyph({ color }: { color?: string }) {
  return <span className="uiProjectGlyph" aria-hidden="true" style={toolColor(color)}><Icon name="project" size={14}/></span>;
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="uiKbd">{children}</kbd>;
}

export function Empty({ icon, title, children, action }: { icon: IconName; title: string; children: ReactNode; action?: ReactNode }) {
  return <div className="uiEmpty"><span className="emptyIcon"><Icon name={icon} size={19}/></span><h2>{title}</h2><p>{children}</p>{action}</div>;
}
/** A pane with nothing to say, such as the detail beside an empty list: only a faint icon, so one message says it all. */
export function Blank({ icon, label }: { icon: IconName; label: string }) {
  return <div className="uiBlank" role="status" aria-label={label}><Icon name={icon} size={30}/></div>;
}
export function Code({ children }: { children: ReactNode }) { return <code className="uiCode">{children}</code>; }
