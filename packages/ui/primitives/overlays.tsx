import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { Checkbox, Collapsible, DropdownMenu, Popover as RadixPopover } from 'radix-ui';
import { Button } from './button';
import { Icon } from './icon';

export const Disclosure = Collapsible.Root;
export const DisclosureTrigger = Collapsible.Trigger;
export const DisclosureContent = Collapsible.Content;
export const Popover = RadixPopover.Root;
export const PopoverTrigger = RadixPopover.Trigger;
export const PopoverPortal = RadixPopover.Portal;
export const PopoverContent = RadixPopover.Content;
export const PopoverClose = RadixPopover.Close;

export const Menu = DropdownMenu.Root;
export const MenuTrigger = DropdownMenu.Trigger;
export const MenuPortal = DropdownMenu.Portal;
export const MenuContent = DropdownMenu.Content;
export const MenuLabel = DropdownMenu.Label;
export const MenuItem = DropdownMenu.Item;
export const MenuRadioGroup = DropdownMenu.RadioGroup;
export const MenuRadioItem = DropdownMenu.RadioItem;
export const MenuItemIndicator = DropdownMenu.ItemIndicator;
export const MenuSeparator = DropdownMenu.Separator;

export function CheckboxOption({ checked, label, detail, icon, onChange }: {
  checked: boolean; label: string; detail?: string; icon: ReactNode; onChange: (checked: boolean) => void;
}) {
  return <Checkbox.Root asChild checked={checked} onCheckedChange={(value) => onChange(value === true)}>
    <Button variant="ghost" aria-label={detail ? `${label}, ${detail}` : label}
      className="min-h-8 w-full justify-start gap-2 px-2 py-1 text-left font-normal">
      <span className={`grid size-3.5 shrink-0 place-items-center rounded-(--radius-input) border ${checked ? 'border-brand bg-brand text-brand-ink' : 'border-line-2 bg-panel'}`}>
        <Checkbox.Indicator><Icon name="check" size={11}/></Checkbox.Indicator>
      </span>
      {icon}
      <span className="grid min-w-0">
        <span className="truncate text-ink">{label}</span>
        {detail && <span className="truncate text-[length:var(--text-xs)] text-ink-3">{detail}</span>}
      </span>
    </Button>
  </Checkbox.Root>;
}

export function LoadingRegion({ children, label, ...props }: ComponentPropsWithoutRef<'div'> & { label: string }) {
  return <div role="status" aria-label={label} {...props}>{children}</div>;
}
