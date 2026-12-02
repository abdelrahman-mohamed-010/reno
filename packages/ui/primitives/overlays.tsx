import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { Checkbox, Collapsible, ContextMenu as RadixContextMenu, DropdownMenu, Popover as RadixPopover } from 'radix-ui';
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
export const MenuSub = DropdownMenu.Sub;
export const MenuSubTrigger = DropdownMenu.SubTrigger;
export const MenuSubContent = DropdownMenu.SubContent;

// A right-click menu looks exactly like every other menu (uiSelectContent, uiSelectItem): the content brings its own
// portal and stays inside the window, so a screen only lists its items.
export const ContextMenu = RadixContextMenu.Root;
export const ContextMenuTrigger = RadixContextMenu.Trigger;
export const ContextMenuSub = RadixContextMenu.Sub;
const menuContent = 'uiSelectContent min-w-56 max-w-80 overflow-y-auto max-h-(--radix-context-menu-content-available-height)';

export function ContextMenuContent({ className, collisionPadding = 8, ...props }: ComponentPropsWithoutRef<typeof RadixContextMenu.Content>) {
  return <RadixContextMenu.Portal>
    <RadixContextMenu.Content collisionPadding={collisionPadding} className={`${menuContent} ${className ?? ''}`} {...props}/>
  </RadixContextMenu.Portal>;
}

export function ContextMenuSubContent({ className, ...props }: ComponentPropsWithoutRef<typeof RadixContextMenu.SubContent>) {
  return <RadixContextMenu.Portal>
    <RadixContextMenu.SubContent sideOffset={4} collisionPadding={8} className={`${menuContent} ${className ?? ''}`} {...props}/>
  </RadixContextMenu.Portal>;
}

export function ContextMenuItem({ className, ...props }: ComponentPropsWithoutRef<typeof RadixContextMenu.Item>) {
  return <RadixContextMenu.Item className={`uiSelectItem ${className ?? ''}`} {...props}/>;
}

export function ContextMenuSubTrigger({ className, children, ...props }: ComponentPropsWithoutRef<typeof RadixContextMenu.SubTrigger>) {
  return <RadixContextMenu.SubTrigger className={`uiSelectItem data-[state=open]:bg-selected ${className ?? ''}`} {...props}>
    {children}<span className="ml-auto flex text-ink-3"><Icon name="right" size={13}/></span>
  </RadixContextMenu.SubTrigger>;
}

export function ContextMenuLabel({ className, ...props }: ComponentPropsWithoutRef<typeof RadixContextMenu.Label>) {
  return <RadixContextMenu.Label className={`px-2 py-1.5 text-sm text-ink-3 ${className ?? ''}`} {...props}/>;
}

export function ContextMenuSeparator({ className, ...props }: ComponentPropsWithoutRef<typeof RadixContextMenu.Separator>) {
  return <RadixContextMenu.Separator className={`my-1 border-t border-line ${className ?? ''}`} {...props}/>;
}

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
