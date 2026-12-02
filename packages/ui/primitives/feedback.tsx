import type { ReactNode } from 'react';
import { Icon, type IconName } from './icon';

export type Tone = 'warn' | 'bad' | 'ok' | 'info' | 'mute' | 'brand' | 'merge' | 'outline';
export function Chip({ tone = 'outline', icon, children }: { tone?: Tone; icon?: IconName; children: ReactNode }) {
  return <span className={`uiChip ${tone === 'outline' ? '' : tone}`}>{icon && <Icon name={icon} size={12}/>} {children}</span>;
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
