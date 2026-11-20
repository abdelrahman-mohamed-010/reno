import type { ReactNode } from 'react';
import { Button } from '../primitives/button';
import { Icon, type IconName } from '../primitives/icon';
import { Popover, PopoverClose, PopoverContent, PopoverPortal, PopoverTrigger } from '../primitives/overlays';

export function FilterPopover({ label, count, first, icon, triggerIcon, wide, onClear, children }: {
  label: string; count: number; first?: string; icon?: ReactNode; triggerIcon?: IconName; onClear: () => void; children: ReactNode;
  /** For content wider than a list, such as a calendar. */
  wide?: boolean;
}) {
  return <Popover>
    <PopoverTrigger asChild>
      <Button size="sm" aria-label={`${label} filter${count ? `, ${count} selected` : ''}`}
        className={`max-w-full gap-(--space-2) ${count ? 'bg-brand-soft text-brand' : 'text-ink-2'}`}>
        {triggerIcon && <Icon name={triggerIcon} size={13}/>}
        <span className={count ? 'text-ink-2' : undefined}>{label}</span>
        {count > 0 && <>{icon}<span className="max-w-24 truncate">{first ?? `${count} selected`}</span>
          {first && count > 1 && <span className="tabular-nums">+{count - 1}</span>}</>}
        <Icon name="down" size={12}/>
      </Button>
    </PopoverTrigger>
    <PopoverPortal>
      <PopoverContent aria-label={`${label} filter`} align="start" sideOffset={5} collisionPadding={8}
        className={`z-50 ${wide ? 'w-auto' : 'w-68'} max-w-(--radix-popover-content-available-width) rounded-(--radius-frame) border border-line bg-panel text-ink shadow-(--shadow)`}>
        {children}
        <div className="flex justify-between border-t border-line p-1">
          <Button variant="ghost" size="sm" disabled={!count} onClick={onClear}>Clear</Button>
          <PopoverClose asChild><Button variant="ghost" size="sm">Done</Button></PopoverClose>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </Popover>;
}
