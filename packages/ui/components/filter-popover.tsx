import type { ReactNode } from 'react';
import { Button, Hint } from '../primitives/button';
import { Icon, type IconName } from '../primitives/icon';
import {
  Menu, MenuContent, MenuItemIndicator, MenuLabel, MenuPortal, MenuRadioGroup, MenuRadioItem, MenuTrigger,
  Popover, PopoverClose, PopoverContent, PopoverPortal, PopoverTrigger,
} from '../primitives/overlays';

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

/** An icon beside the filters that picks how the list is grouped. Tinted when it isn’t the default. */
export function GroupByMenu<T extends string>({ value, options, fallback, onChange }: {
  value: T; options: readonly { value: T; label: string; icon: IconName }[]; fallback: T; onChange: (value: T) => void;
}) {
  const current = options.find((option) => option.value === value) ?? options[0];
  return <Menu modal={false}>
    <Hint label={`Grouped by ${current.label.toLowerCase()}`}>
      <MenuTrigger asChild>
        <Button size="sm" aria-label={`Group by, ${current.label.toLowerCase()} now`}
          className={`uiIconButton ${value === fallback ? 'text-ink-2' : 'bg-brand-soft text-brand'}`}><Icon name="group" size={14}/></Button>
      </MenuTrigger>
    </Hint>
    <MenuPortal>
      <MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-44">
        <MenuLabel className="px-2 py-1.5 text-sm text-ink-3">Group by</MenuLabel>
        <MenuRadioGroup value={value} onValueChange={(next) => onChange(next as T)}>
          {options.map((option) => <MenuRadioItem key={option.value} className="uiSelectItem" value={option.value}>
            <Icon name={option.icon} size={14}/>{option.label}
            <MenuItemIndicator className="selectIndicator"><Icon name="check" size={14}/></MenuItemIndicator>
          </MenuRadioItem>)}
        </MenuRadioGroup>
      </MenuContent>
    </MenuPortal>
  </Menu>;
}
