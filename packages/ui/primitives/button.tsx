import { forwardRef, type ComponentPropsWithoutRef } from 'react';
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
  return <Tooltip.Root>
    <Tooltip.Trigger asChild><Button {...props} variant={boxed ? 'default' : 'ghost'} className={`uiIconButton ${props.className ?? ''}`} aria-label={label}><Icon name={icon}/></Button></Tooltip.Trigger>
    <Tooltip.Portal><Tooltip.Content className="uiTooltip" sideOffset={5}>{label}</Tooltip.Content></Tooltip.Portal>
  </Tooltip.Root>;
}
export const TooltipProvider = Tooltip.Provider;
