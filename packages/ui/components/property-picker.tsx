import type { ReactNode } from 'react';
import { Command } from 'cmdk';
import { Hint } from '../primitives/button';
import { Icon } from '../primitives/icon';
import { Popover, PopoverContent, PopoverPortal, PopoverTrigger } from '../primitives/overlays';

/** One choice in a property picker. `detail`: quieter words after the label, such as a label's group. */
export type PickerOption = { id: string; label: string; icon?: ReactNode; detail?: string; selected?: boolean };

/**
 * Changing one property of something, the way Linear does it: the property is a button; it opens a small list with a
 * search box, on the current choice, where arrows and Enter pick. One choice closes it; with `multi`, each row checks
 * or unchecks and the list stays open.
 */
export function PropertyPicker({ label, placeholder, open, onOpenChange, options, multi, onPick, loading, problem, children }: {
  /** The trigger's tooltip and the list's name, such as "Change status". */
  label: string;
  /** In the search box, such as "Change status…". */
  placeholder: string;
  open: boolean; onOpenChange: (open: boolean) => void;
  options: PickerOption[];
  multi?: boolean;
  onPick: (id: string) => void;
  /** The choices are on their way (only the first time: after that, the last ones show). */
  loading?: boolean;
  problem?: string | null;
  /** The trigger, a button. */
  children: ReactNode;
}) {
  const current = multi ? undefined : options.find(({ selected }) => selected)?.id;
  return <Popover open={open} onOpenChange={onOpenChange}>
    <Hint label={label}><PopoverTrigger asChild>{children}</PopoverTrigger></Hint>
    <PopoverPortal>
      <PopoverContent align="start" sideOffset={4} collisionPadding={8} className="propertyPicker" aria-label={label}
        onCloseAutoFocus={(event) => {
          // Opening another picker closes this one: focus stays in the new one (taking it back would close it).
          if (document.activeElement?.closest('.propertyPicker')) event.preventDefault();
        }}>
        <Command label={label} loop vimBindings={false} defaultValue={current}>
          <Command.Input className="pickerSearch" placeholder={placeholder}/>
          <Command.List className="pickerList uiScroll">
            {loading
              ? <div className="pickerLoading" aria-busy="true" aria-label="Reading the choices">
                {['w-2/5', 'w-1/2', 'w-1/3'].map((width) => <span key={width} className="pickerSkelRow"><span className="pickerSkelDot"/><span className={`pickerSkel ${width}`}/></span>)}
              </div>
              : <Command.Empty className="pickerEmpty">Nothing matches.</Command.Empty>}
            {!loading && options.map((option) => <Command.Item key={option.id} value={option.id} keywords={[option.label, option.detail ?? '']}
              className="pickerItem" data-checked={option.selected || undefined} onSelect={() => onPick(option.id)}>
              {multi && <span className="uiCheckbox sm pickerCheck" data-state={option.selected ? 'checked' : 'unchecked'} aria-hidden="true">
                {option.selected && <Icon name="check" size={10}/>}
              </span>}
              {option.icon && <span className="pickerIcon">{option.icon}</span>}
              <span className="pickerLabel">{option.label}{option.detail && <span className="pickerDetail">{option.detail}</span>}</span>
              {!multi && option.selected && <span className="pickerMark"><Icon name="check" size={14}/></span>}
            </Command.Item>)}
          </Command.List>
          {problem && <p className="pickerProblem" role="alert">{problem}</p>}
        </Command>
      </PopoverContent>
    </PopoverPortal>
  </Popover>;
}
