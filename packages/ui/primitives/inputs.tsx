import { forwardRef, useId, type ComponentPropsWithoutRef } from 'react';
import { Select as SelectPrimitive, Switch as SwitchPrimitive } from 'radix-ui';
import { Kbd } from './feedback';
import { Fieldset, Label, useFieldControl } from './fields';
import { Icon, Logo } from './icon';

export const Input = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<'input'>>(function Input(props, ref) {
  const control = useFieldControl(props);
  return <input {...props} {...control} ref={ref} className={`uiInput ${props.className ?? ''}`}/>;
});

export const SearchInput = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<'input'> & { label: string; shortcut?: string }>(
  function SearchInput({ label, shortcut, ...props }, ref) {
    const id = useId();
    return <Label htmlFor={id} className="searchBox">
      <span className="sr-only">{label}</span><Icon name="search" size={15}/>
      <Input {...props} ref={ref} id={id}/>
      {shortcut && <span aria-hidden="true"><Kbd>{shortcut}</Kbd></span>}
    </Label>;
  },
);
export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <SwitchPrimitive.Root className="uiSwitch" checked={checked} onCheckedChange={onChange} aria-label={label} disabled={disabled}><SwitchPrimitive.Thumb /></SwitchPrimitive.Root>;
}

export function Select({ label, value, onChange, options, compact }: {
  label?: string; value: string; onChange: (value: string) => void; options: { value: string; label: string; app?: string }[]; compact?: boolean;
}) {
  const { id, required, disabled, 'aria-describedby': describedBy, 'aria-invalid': invalid } = useFieldControl({});
  return <SelectPrimitive.Root value={value} onValueChange={onChange} required={required} disabled={disabled}>
    <SelectPrimitive.Trigger id={id} className={`uiSelect ${compact ? 'compact' : ''}`} aria-label={label}
      aria-describedby={describedBy} aria-invalid={invalid}>
      {compact && value === 'all' ? label : <SelectPrimitive.Value placeholder={label}/>}
      <SelectPrimitive.Icon><Icon name="down" size={12}/></SelectPrimitive.Icon>
    </SelectPrimitive.Trigger>
    <SelectPrimitive.Portal><SelectPrimitive.Content className="uiSelectContent" position="popper" sideOffset={5} align="start">
      <SelectPrimitive.Viewport>
        {options.map((option) => <SelectPrimitive.Item key={option.value} className="uiSelectItem" value={option.value}>
          {option.app && <Logo name={option.app} size={14}/>}
          <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
          <SelectPrimitive.ItemIndicator className="selectIndicator"><Icon name="check" size={13}/></SelectPrimitive.ItemIndicator>
        </SelectPrimitive.Item>)}
      </SelectPrimitive.Viewport>
    </SelectPrimitive.Content></SelectPrimitive.Portal>
  </SelectPrimitive.Root>;
}

function clockOptions(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const value = String(index).padStart(2, '0');
    return { value, label: value };
  });
}
const clockHours = clockOptions(24);
const clockMinutes = clockOptions(60);

export function TimeSelect({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [hour, minute] = value.split(':');
  return <Fieldset legend={label}>
    <div className="flex items-center gap-1.5">
      <Select label={`${label} hour`} value={hour} onChange={(next) => onChange(`${next}:${minute}`)} options={clockHours}/>
      <span aria-hidden="true" className="text-ink-3">:</span>
      <Select label={`${label} minute`} value={minute} onChange={(next) => onChange(`${hour}:${next}`)} options={clockMinutes}/>
    </div>
  </Fieldset>;
}
