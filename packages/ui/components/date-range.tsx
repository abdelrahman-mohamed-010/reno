import { DayPicker, type DateRange } from '@daypicker/react';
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

/** A one-month range calendar in Reno's style. Days after `latest` can't be picked. */
export function DateRangeCalendar({ selected, onSelect, latest = new Date(), label }: {
  selected?: DateRange; onSelect: (range?: DateRange) => void; latest?: Date; label: string;
}) {
  return <DayPicker mode="range" selected={selected} onSelect={onSelect} aria-label={label}
    defaultMonth={selected?.to ?? selected?.from ?? latest} endMonth={latest} disabled={{ after: latest }}
    showOutsideDays fixedWeeks classNames={classNames}
    components={{ Chevron: ({ orientation }) => <Icon name={orientation === 'left' ? 'left' : 'right'} size={14}/> }}/>;
}
