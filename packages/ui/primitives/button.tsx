import { forwardRef, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react';
import { Slot, Tooltip } from 'radix-ui';
import { Icon, type IconName } from './icon';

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

export function IconButton({ icon, label, boxed, ...props }: ButtonProps & { icon: IconName; label: string; boxed?: boolean }) {
  return <Hint label={label}>
    <Button {...props} variant={boxed ? 'default' : 'ghost'} className={`uiIconButton ${props.className ?? ''}`} aria-label={label}><Icon name={icon}/></Button>
  </Hint>;
}

/**
 * Reno's tooltip, for anything that needs one: never the browser's `title`, which looks different on every system
 * and can't be styled. The child must take a ref (a button, or a span).
 */
export function Hint({ label, side = 'top', children }: { label: ReactNode; side?: 'top' | 'right' | 'bottom' | 'left'; children: ReactElement }) {
  return <Tooltip.Root>
    <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content className="uiTooltip" side={side} sideOffset={5}>{label}</Tooltip.Content></Tooltip.Portal>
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
