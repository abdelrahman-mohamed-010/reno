/**
 * Keyboard shortcuts as people read them. A binding is written the way the hotkeys library takes it: `e`, `shift+e`,
 * `mod+k` (⌘ on a Mac, Ctrl elsewhere), `slash`, or a sequence like `g>i` (press G, then I).
 */
const apple = typeof navigator !== 'undefined' && /mac|iphone|ipad|ipod/i.test(navigator.platform || navigator.userAgent);

// [shown on a Mac, shown elsewhere, read aloud]
const names: Record<string, [string, string, string]> = {
  mod: ['⌘', 'Ctrl', apple ? 'Command' : 'Control'],
  ctrl: ['⌃', 'Ctrl', 'Control'],
  meta: ['⌘', 'Win', apple ? 'Command' : 'Windows'],
  shift: ['⇧', 'Shift', 'Shift'],
  alt: ['⌥', 'Alt', apple ? 'Option' : 'Alt'],
  enter: ['↵', 'Enter', 'Enter'],
  escape: ['Esc', 'Esc', 'Escape'],
  slash: ['/', '/', 'Slash'],
  up: ['↑', '↑', 'Up arrow'], down: ['↓', '↓', 'Down arrow'],
  space: ['Space', 'Space', 'Space'],
};
// Keys typed with Shift that people know by their character.
const typed: Record<string, [string, string]> = { 'shift+slash': ['?', 'Question mark'] };

// One-key shortcuts (letters, and sequences like G then I) can be turned off, and their hints go with them.
// Shortcuts with Ctrl, ⌘ or Alt, and ? and Esc, always work.
let singleKeys = true;
export const allowSingleKeys = (on: boolean) => { singleKeys = on; };
export function keysWork(keys: string) {
  const binding = keys.toLowerCase();
  return singleKeys || binding === 'shift+slash' || binding === 'escape' || binding.split('+').some((key) => ['mod', 'ctrl', 'meta', 'alt'].includes(key));
}

/** Each step of a binding (one for a plain shortcut, more for a sequence), as the keys to show. */
export function keySteps(keys: string) {
  return keys.toLowerCase().split('>').map((step) => {
    const character = typed[step.trim()];
    if (character) return [character[0]];
    return step.split('+').map((key) => names[key.trim()]?.[apple ? 0 : 1] ?? key.trim().toUpperCase());
  });
}

/** The binding in words, such as "Shift+E" or "G then I", for screen readers and plain text. */
export function spokenKeys(keys: string) {
  return keys.toLowerCase().split('>').map((step) => typed[step.trim()]?.[1]
    ?? step.split('+').map((key) => names[key.trim()]?.[2] ?? key.trim().toUpperCase()).join('+')).join(' then ');
}

/** The binding as compact text for a sentence: "Ctrl+K" or "⌘K", "G then I". */
export function shortcutText(keys: string) {
  return keySteps(keys).map((step) => step.join(apple ? '' : '+')).join(' then ');
}

/** The value for `aria-keyshortcuts`. A sequence has no ARIA form, so it gets none. */
export function ariaKeys(keys?: string) {
  if (!keys || keys.includes('>') || !keysWork(keys)) return undefined;
  if (typed[keys.toLowerCase()]) return `Shift+${typed[keys.toLowerCase()][0]}`;
  return keys.split('+').map((key) => {
    const name = key.trim().toLowerCase();
    return name === 'mod' ? apple ? 'Meta' : 'Control' : name === 'ctrl' ? 'Control' : name === 'escape' ? 'Escape' : name === 'slash' ? '/'
      : names[name] ? name[0].toUpperCase() + name.slice(1) : name.toUpperCase();
  }).join('+');
}

/**
 * A shortcut drawn as keycaps, with its words for screen readers. `spoken={false}` where the control already announces
 * it through `aria-keyshortcuts`. Nothing shows for a shortcut that's turned off.
 */
export function Keys({ keys, spoken = true, className = '' }: { keys: string; spoken?: boolean; className?: string }) {
  if (!keysWork(keys)) return null;
  const steps = keySteps(keys);
  return <span className={`uiKeys ${className}`} aria-hidden={spoken ? undefined : true}>
    <span className="uiKeysCaps" aria-hidden={spoken ? true : undefined}>
      {steps.map((step, index) => <span key={index} className="uiKeysStep">
        {index > 0 && <span className="uiKeysThen">then</span>}
        {step.map((key) => <kbd key={key} className="uiKbd">{key}</kbd>)}
      </span>)}
    </span>
    {spoken && <span className="sr-only">{spokenKeys(keys)}</span>}
  </span>;
}
