import { useState, type ReactNode } from 'react';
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

/** How a filter's options move around the panel: back to the list of filters, or close it (for a dialog of its own). */
export type FilterNav = { back: () => void; close: () => void };

/**
 * One filter in a `FilterMenu`: what it's set to (`summary`, `count`) and its options. A filter with several choices
 * (apps, sessions) has `onClear` and a Clear and Done row under them; one with a single choice goes back once picked.
 */
export type FilterSection = {
  key: string; label: string; icon: IconName; count: number; summary?: ReactNode; content: (nav: FilterNav) => ReactNode; onClear?: () => void;
};

/** A filter's choices, one of them picked: "Any" first, then each option, with a check on the one that's on. */
export function FilterChoices({ options, value, onPick }: {
  options: readonly { value: string; label: string; detail?: string }[]; value?: string; onPick: (value?: string) => void;
}) {
  return <div className="grid p-1">
    {[{ value: undefined, label: 'Any' }, ...options].map((option) => <Button key={option.value ?? 'any'} variant="ghost" className="filterMenuRow"
      aria-pressed={value === option.value} onClick={() => onPick(option.value)}>
      <span>{option.label}</span>
      {'detail' in option && option.detail && <span className="filterMenuValue">{option.detail}</span>}
      <span className="filterMenuCheck">{value === option.value && <Icon name="check" size={14}/>}</span>
    </Button>)}
  </div>;
}

/**
 * Every filter behind one icon in the list's header. It opens on the list of filters, each with what it's set to; a
 * filter opens its options in the same panel, and its whole title row goes back. Tinted while any filter is on, like the
 * group-by icon.
 */
export function FilterMenu({ sections, onClearAll }: { sections: FilterSection[]; onClearAll: () => void }) {
  const [open, setOpen] = useState(false);
  const [shown, setShown] = useState<string>();
  // How many filters are on, not how many values: two apps is one filter.
  const count = sections.filter((section) => section.count > 0).length;
  const current = sections.find(({ key }) => key === shown);
  const nav: FilterNav = { back: () => setShown(undefined), close: () => { setOpen(false); setShown(undefined); } };
  const footer = (clear: () => void, label: string, on: boolean) => <div className="flex justify-between border-t border-line p-1">
    <Button variant="ghost" size="sm" disabled={!on} onClick={clear}>{label}</Button>
    <PopoverClose asChild><Button variant="ghost" size="sm">Done</Button></PopoverClose>
  </div>;
  return <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setShown(undefined); }}>
    <Hint label={count ? `Filters, ${count} on` : 'Filter'}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={count ? `Filters, ${count} on` : 'Filter'}
          className={`uiIconButton filterTool ${count ? 'bg-brand-soft text-brand' : 'text-ink-2'}`}><Icon name="filter" size={14}/></Button>
      </PopoverTrigger>
    </Hint>
    <PopoverPortal>
      <PopoverContent aria-label={current ? `${current.label} filter` : 'Filters'} align="end" sideOffset={5} collisionPadding={8}
        className="filterMenu z-50 w-72 max-w-(--radix-popover-content-available-width) rounded-(--radius-frame) border border-line bg-panel text-ink shadow-(--shadow)">
        {current ? <>
          <div className="filterMenuHead">
            <Button variant="ghost" className="filterMenuBack" aria-label={`${current.label}, back to all filters`} onClick={nav.back}>
              <Icon name="left" size={14}/><span>{current.label}</span>
            </Button>
          </div>
          {current.content(nav)}
          {current.onClear && footer(current.onClear, 'Clear', current.count > 0)}
        </> : <>
          <div className="grid p-1">
            {sections.map((section) => <Button key={section.key} variant="ghost" className="filterMenuRow" onClick={() => setShown(section.key)}>
              <Icon name={section.icon} size={14}/>
              <span>{section.label}</span>
              <span className="filterMenuValue">{section.count ? section.summary ?? `${section.count} on` : 'Any'}</span>
              <Icon name="right" size={13}/>
            </Button>)}
          </div>
          {footer(onClearAll, 'Clear all', count > 0)}
        </>}
      </PopoverContent>
    </PopoverPortal>
  </Popover>;
}

/** An icon in the list's header that picks how the list is grouped. Tinted when it isn’t the default. */
export function GroupByMenu<T extends string>({ value, options, fallback, onChange }: {
  value: T; options: readonly { value: T; label: string; icon: IconName }[]; fallback: T; onChange: (value: T) => void;
}) {
  const current = options.find((option) => option.value === value) ?? options[0];
  return <Menu modal={false}>
    <Hint label={`Grouped by ${current.label.toLowerCase()}`}>
      <MenuTrigger asChild>
        <Button size="sm" variant="ghost" aria-label={`Group by, ${current.label.toLowerCase()} now`}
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
