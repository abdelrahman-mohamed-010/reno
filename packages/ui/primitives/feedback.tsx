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
export function Code({ children }: { children: ReactNode }) { return <code className="uiCode">{children}</code>; }
