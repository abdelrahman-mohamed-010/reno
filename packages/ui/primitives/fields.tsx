import { createContext, useContext, useId, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from 'react';
import { Label as RadixLabel } from 'radix-ui';

type ControlProps = Pick<ComponentPropsWithoutRef<'input'>, 'id' | 'required' | 'disabled' | 'aria-describedby' | 'aria-invalid'>;
const FieldContext = createContext<ControlProps | null>(null);

export function useFieldControl(props: ControlProps) {
  const field = useContext(FieldContext);
  return {
    id: props.id ?? field?.id,
    required: props.required ?? field?.required,
    disabled: props.disabled ?? field?.disabled,
    'aria-describedby': [props['aria-describedby'], field?.['aria-describedby']].filter(Boolean).join(' ') || undefined,
    'aria-invalid': props['aria-invalid'] ?? field?.['aria-invalid'],
  };
}

export function Label({ optional, children, ...props }: ComponentPropsWithoutRef<typeof RadixLabel.Root> & { optional?: boolean }) {
  return <RadixLabel.Root {...props}>{children}{optional && <> <span className="muted">(optional)</span></>}</RadixLabel.Root>;
}

export function Field({
  label, description, error, required, optional, disabled, id, compact, children,
}: {
  label: ReactNode; description?: ReactNode; error?: ReactNode; required?: boolean; optional?: boolean;
  disabled?: boolean; id?: string; compact?: boolean; children: ReactElement;
}) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const descriptionId = description ? `${controlId}-description` : undefined;
  const errorId = error ? `${controlId}-error` : undefined;
  return <FieldContext.Provider value={{
    id: controlId, required, disabled,
    'aria-describedby': [descriptionId, errorId].filter(Boolean).join(' ') || undefined,
    'aria-invalid': error ? true : undefined,
  }}>
    <div className={compact ? 'uiField uiFieldCompact' : 'uiField'}>
      <Label htmlFor={controlId} optional={optional}>{label}</Label>
      {children}
      {description && <FieldHint id={descriptionId}>{description}</FieldHint>}
      {error && <FormError id={errorId} as="div">{error}</FormError>}
    </div>
  </FieldContext.Provider>;
}

export function Fieldset({ legend, children }: { legend: string; children: ReactNode }) {
  return <fieldset className="min-w-0">
    <legend className="mb-1 text-sm font-medium text-ink-2">{legend}</legend>
    {children}
  </fieldset>;
}

export function FieldHint({ children, id }: { children: ReactNode; id?: string }) {
  return <span id={id} className="text-ink-3">{children}</span>;
}

export function FormError({ children, id, className = '', as: Element = 'p' }: {
  children?: ReactNode; id?: string; className?: string; as?: 'p' | 'div';
}) {
  return children ? <Element id={id} className={`problemText ${className}`} role="alert">{children}</Element> : null;
}

const formLayouts = {
  stacked: 'form',
  inline: 'flex flex-wrap items-end gap-(--space-4)',
  settings: 'settingsForm',
};

export function Form({ layout = 'stacked', className = '', ...props }: ComponentPropsWithoutRef<'form'> & { layout?: keyof typeof formLayouts }) {
  return <form {...props} className={`${formLayouts[layout]} ${className}`}/>;
}

export function FormStack({ children }: { children: ReactNode }) {
  return <div className="form">{children}</div>;
}

export function FormActions({ children, align = 'end' }: { children: ReactNode; align?: 'start' | 'end' }) {
  return <div className={align === 'end' ? 'uiDialogActions' : 'flex flex-wrap items-center gap-(--space-3)'}>{children}</div>;
}
