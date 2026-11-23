import { DayPicker, type DateRange } from '@daypicker/react';
import { Button } from '../primitives/button';
import { Icon } from '../primitives/icon';

export type { DateRange };

// DayPicker's parts, mapped to Reno's own classes (calendar.css). No library stylesheet is loaded.
const classNames = {
  root: 'uiCalendar', months: 'calMonths', month: 'calMonth', month_caption: 'calCaption', caption_label: 'calCaptionLabel',
  nav: 'calNav', button_previous: 'calNavButton', button_next: 'calNavButton', month_grid: 'calGrid',
  weekdays: 'calWeekdays', weekday: 'calWeekday', week: 'calWeek', day: 'calDay', day_button: 'calDayButton',
  selected: 'isSelected', range_start: 'isRangeStart', range_middle: 'isRangeMiddle', range_end: 'isRangeEnd',
  today: 'isToday', outside: 'isOutside', disabled: 'isDisabled', hidden: 'isHidden', focused: 'isFocused',
};

/** A one-month range calendar in Reno's style. Days after `latest` can't be picked. `onSelect` also gets the day clicked. */
export function DateRangeCalendar({ selected, onSelect, latest = new Date(), label, weekStartsOn }: {
  selected?: DateRange; onSelect: (range?: DateRange, day?: Date) => void; latest?: Date; label: string;
  /** 0 for Sunday, 1 for Monday; the browser's language when left out. */
  weekStartsOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
}) {
  return <DayPicker mode="range" selected={selected} onSelect={onSelect} aria-label={label} weekStartsOn={weekStartsOn}
    defaultMonth={selected?.to ?? selected?.from ?? latest} endMonth={latest} disabled={{ after: latest }}
    showOutsideDays fixedWeeks classNames={classNames}
    components={{ Chevron: ({ orientation }) => <Icon name={orientation === 'left' ? 'left' : 'right'} size={14}/> }}/>;
}

/**
 * A date filter in one place: quick ranges on the left, a calendar for any range on the right. The calendar also shows
 * the range a quick choice covers; picking a day from there starts a new range.
 */
export function DateRangePicker({ presets, preset, selected, onPreset, onRange, latest, weekStartsOn }: {
  presets: readonly { value: string; label: string }[]; preset?: string; selected?: DateRange; latest?: Date; weekStartsOn?: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  onPreset: (preset?: string) => void; onRange: (range?: DateRange) => void;
}) {
  return <div className="uiDatePicker">
    <div className="uiDatePresets" role="group" aria-label="Quick ranges">
      <Button variant="ghost" size="sm" aria-pressed={!preset && !selected} onClick={() => onPreset()}>Any time</Button>
      {presets.map((option) => <Button key={option.value} variant="ghost" size="sm" aria-pressed={preset === option.value}
        onClick={() => onPreset(option.value)}>{option.label}</Button>)}
    </div>
    <div className="uiDatePickerCalendar">
      <DateRangeCalendar label="Choose dates" selected={selected} latest={latest} weekStartsOn={weekStartsOn}
        onSelect={(range, day) => onRange(preset && day ? { from: day, to: day } : range)}/>
    </div>
  </div>;
}
