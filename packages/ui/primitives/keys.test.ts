import { describe, expect, it } from 'vitest';
import { ariaKeys, keySteps, shortcutText, spokenKeys } from './keys';

// Tests run without a Mac user agent, so modifiers read as on Windows and Linux.
describe('shortcut labels', () => {
  it('shows each key as a keycap, and a sequence as steps', () => {
    expect(keySteps('e')).toEqual([['E']]);
    expect(keySteps('shift+e')).toEqual([['Shift', 'E']]);
    expect(keySteps('mod+k')).toEqual([['Ctrl', 'K']]);
    expect(keySteps('g>i')).toEqual([['G'], ['I']]);
    expect(keySteps('shift+slash')).toEqual([['?']]);
    expect(keySteps('slash')).toEqual([['/']]);
    expect(keySteps('escape')).toEqual([['Esc']]);
  });

  it('reads them in words for screen readers and sentences', () => {
    expect(spokenKeys('shift+e')).toBe('Shift+E');
    expect(spokenKeys('g>i')).toBe('G then I');
    expect(spokenKeys('shift+slash')).toBe('Question mark');
    expect(spokenKeys('mod+k')).toBe('Control+K');
    expect(shortcutText('mod+k')).toBe('Ctrl+K');
    expect(shortcutText('g>a')).toBe('G then A');
  });

  it('gives aria-keyshortcuts its own names, and none for a sequence', () => {
    expect(ariaKeys('e')).toBe('E');
    expect(ariaKeys('shift+e')).toBe('Shift+E');
    expect(ariaKeys('mod+k')).toBe('Control+K');
    expect(ariaKeys('shift+slash')).toBe('Shift+?');
    expect(ariaKeys('escape')).toBe('Escape');
    expect(ariaKeys('g>i')).toBeUndefined();
    expect(ariaKeys()).toBeUndefined();
  });
});
