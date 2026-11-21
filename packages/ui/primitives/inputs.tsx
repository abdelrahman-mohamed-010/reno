import { forwardRef, useId, type ComponentPropsWithoutRef } from 'react';
import { Checkbox as CheckboxPrimitive, Select as SelectPrimitive, Switch as SwitchPrimitive } from 'radix-ui';
import { Kbd } from './feedback';
import { Field, Label, useFieldControl } from './fields';
import { Icon, Logo } from './icon';

export const Input = forwardRef<HTMLInputElement, ComponentPropsWithoutRef<'input'>>(function Input(props, ref) {
  const control = useFieldControl(props);
  return <input {...props} {...control} ref={ref} className={`uiInput ${props.className ?? ''}`}/>;
});

export const Textarea = forwardRef<HTMLTextAreaElement, ComponentPropsWithoutRef<'textarea'>>(function Textarea(props, ref) {
  const control = useFieldControl(props);
  return <textarea {...props} {...control} ref={ref} className={`uiInput h-auto resize-y ${props.className ?? ''}`}/>;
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

/** A checkbox on its own, named by `label`. `indeterminate` shows a dash, for “some of these”. */
export function Checkbox({ checked, onChange, label, id, disabled }: {
  checked: boolean | 'indeterminate'; onChange: (checked: boolean) => void; label: string; id?: string; disabled?: boolean;
}) {
  return <CheckboxPrimitive.Root id={id} className="uiCheckbox" checked={checked} disabled={disabled} aria-label={label}
    onCheckedChange={(value) => onChange(value === true)}>
    <CheckboxPrimitive.Indicator><Icon name={checked === 'indeterminate' ? 'minus' : 'check'} size={12}/></CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>;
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

export function TimeSelect({ label, value, onChange, disabled }: { label: string; value: string; onChange: (value: string) => void; disabled?: boolean }) {
  return <Field label={label} disabled={disabled} required compact>
    <Input type="time" value={value} onChange={(event) => onChange(event.currentTarget.value)}/>
  </Field>;
}
