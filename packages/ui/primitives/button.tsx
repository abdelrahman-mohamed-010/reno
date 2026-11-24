import { forwardRef, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react';
import { Slot, Tooltip } from 'radix-ui';
import { Icon, type IconName } from './icon';
import { ariaKeys, Keys, keysWork } from './keys';

export type ButtonProps = ComponentPropsWithoutRef<'button'> & {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'brand';
  size?: 'sm' | 'md'; asChild?: boolean;
};
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'default', size = 'md', asChild, className = '', ...props }, ref,
) {
  const classes = `uiButton ${variant} ${size} ${className}`;
  if (asChild) return <Slot.Root ref={ref} className={classes} {...props}/>;
  return <button ref={ref} type="button" className={classes} {...props}/>;
});

export function IconButton({ icon, label, boxed, keys, ...props }: ButtonProps & { icon: IconName; label: string; boxed?: boolean; keys?: string }) {
  return <Hint label={label} keys={keys}>
    <Button {...props} variant={boxed ? 'default' : 'ghost'} className={`uiIconButton ${props.className ?? ''}`} aria-label={label}><Icon name={icon}/></Button>
  </Hint>;
}

/** An icon that opens a page in a new tab, named by its tooltip (and its shortcut, if it has one). */
export function IconLink({ icon, label, href, keys }: { icon: IconName; label: string; href: string; keys?: string }) {
  return <Hint label={label} keys={keys}>
    <Button asChild variant="ghost" className="uiIconButton"><a href={href} target="_blank" rel="noreferrer" aria-label={label}><Icon name={icon}/></a></Button>
  </Hint>;
}

/**
 * Reno's tooltip, for anything that needs one: never the browser's `title`, which looks different on every system
 * and can't be styled. The child must take a ref (a button, or a span). With `keys`, the tooltip shows the shortcut
 * next to the label, and the child announces it through `aria-keyshortcuts`.
 */
export function Hint({ label, keys, side = 'top', onOpenChange, children }: {
  label: ReactNode; keys?: string; side?: 'top' | 'right' | 'bottom' | 'left';
  /** For a tooltip that loads what it shows when it first opens. */
  onOpenChange?: (open: boolean) => void;
  children: ReactElement;
}) {
  const shown = keys && keysWork(keys) ? keys : undefined;
  return <Tooltip.Root onOpenChange={onOpenChange}>
    <Tooltip.Trigger asChild aria-keyshortcuts={ariaKeys(shown)}>{children}</Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content className="uiTooltip" data-keys={shown ? '' : undefined} side={side} sideOffset={5}>
      {shown ? <><span>{label}</span><Keys keys={shown} spoken={!ariaKeys(shown)}/></> : label}
    </Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root>;
}
export const TooltipProvider = Tooltip.Provider;

/** A small switch between a few views, labeled in words so it needs no tooltip. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; disabled?: boolean;
}) {
  return <div className="uiSegmented" role="group" aria-label={label}>
    {options.map((option) => <button key={option.value} type="button" aria-pressed={option.value === value} disabled={disabled}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>;
}
