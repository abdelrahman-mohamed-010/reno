import { useState } from 'react';
import type { DateRange } from '@reno/ui';
import { datePresets, dayFromKey, dayKey, type DateFilterValue, type DatePreset } from '../lib/filters';

const options = [{ label: 'Any time', value: 'all' }, ...datePresets, { label: 'Custom range…', value: 'custom' }];

/** The Date field in More: a quick range, or Custom range, which shows the calendar until a range is picked. */
export function useDateField(value: DateFilterValue | undefined, onChange: (value?: DateFilterValue) => void) {
  const [picking, setPicking] = useState(false);
  const custom = value && 'from' in value ? { from: dayFromKey(value.from), to: dayFromKey(value.to) } : undefined;
  const choice = custom || picking ? 'custom' : value && 'preset' in value ? value.preset : 'all';
  return {
    choice, options, custom,
    choose: (next: string) => {
      setPicking(next === 'custom');
      if (next === 'all') onChange();
      else if (next !== 'custom') onChange({ preset: next as DatePreset });
    },
    pick: (range?: DateRange) => onChange(range?.from ? { from: dayKey(range.from), to: dayKey(range.to ?? range.from) } : undefined),
  };
}
