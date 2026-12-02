import { useState } from 'react';
import type { DateRange } from '@reno/ui';
import { datePresets, dateLabel, dayFromKey, dayKey, type DateFilterValue, type DatePreset } from '../lib/filters';

/**
 * The Date filter: a quick range is one click; "Custom range…" opens a dialog with the calendar, and nothing changes
 * until Apply. `choice` is what's on: "custom", a preset, or undefined for any time.
 */
export function useDateField(value: DateFilterValue | undefined, onChange: (value?: DateFilterValue) => void) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DateRange>();
  const custom = value && 'from' in value ? { from: dayFromKey(value.from), to: dayFromKey(value.to) } : undefined;
  const choice = custom ? 'custom' : value && 'preset' in value ? value.preset : undefined;
  return {
    choice,
    options: [...datePresets, { value: 'custom', label: 'Custom range…', detail: value && custom ? dateLabel(value) : undefined }],
    pick(next?: string) {
      if (next === 'custom') { setDraft(custom); setOpen(true); }
      else onChange(next ? { preset: next as DatePreset } : undefined);
    },
    dialog: {
      open, draft, setDraft,
      cancel: () => setOpen(false),
      apply() {
        if (draft?.from) onChange({ from: dayKey(draft.from), to: dayKey(draft.to ?? draft.from) });
        setOpen(false);
      },
    },
  };
}
