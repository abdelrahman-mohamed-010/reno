import { useState } from 'react';

/**
 * A comma-separated list typed as text. Entries that match `pattern` are kept when the field loses focus; the rest are
 * named so the person can fix them, and never saved, so a half-typed value can't make the workflow invalid. Entries
 * split on commas and spaces, or only on commas when they may be phrases.
 */
export function useDraftList(
  values: string[],
  onChange: (values: string[]) => void,
  pattern: RegExp,
  { phrases = false, max = 20, normalize }: { phrases?: boolean; max?: number; normalize?: (entry: string) => string } = {},
) {
  const [text, setText] = useState(values.join(', '));
  const [invalid, setInvalid] = useState('');
  return {
    text, setText, invalid,
    commit() {
      const entries = [...new Set(text.split(phrases ? /,/ : /[\s,]+/).map((entry) => {
        const trimmed = entry.trim().replace(/\s+/g, ' ');
        return trimmed && normalize ? normalize(trimmed) : trimmed;
      }).filter(Boolean))];
      const valid = entries.filter((entry) => pattern.test(entry)).slice(0, max);
      setInvalid(entries.filter((entry) => !pattern.test(entry)).join(', '));
      setText(valid.concat(entries.filter((entry) => !pattern.test(entry))).join(', '));
      onChange(valid);
    },
  };
}
