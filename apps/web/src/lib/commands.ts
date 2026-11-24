import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { create } from 'zustand';
import { keysWork, type IconName } from '@reno/ui';
import { focusOpener } from './focus';
import { insideOverlay } from './shortcuts';

export const commandGroups = ['This item', 'Inbox', 'Search', 'Go to', 'Workspaces', 'App'] as const;
export type CommandGroup = typeof commandGroups[number];

/**
 * Something you can do from the keyboard or the command menu. One definition gives the shortcut, the menu entry and
 * the line in the ? sheet, so they can't drift apart.
 */
export type Command = {
  id: string; label: string; group: CommandGroup; icon?: IconName; logo?: string; keywords?: string[];
  /** The hotkeys binding: `e`, `shift+e`, `mod+k`, `slash`, or a sequence like `g>i`. */
  keys?: string;
  /** Works while typing in a text box too, like the command menu's own Ctrl+K. */
  anywhere?: boolean;
  /** Left out of the command menu: keys that only make sense pressed, such as Enter on the list. */
  hidden?: boolean;
  run: () => void;
};

export { allowSingleKeys } from '@reno/ui';

// Each screen registers its commands under its own name; the latest version is kept in a ref so menus run fresh code.
const sources = new Map<string, { current: Command[] }>();
const listeners = new Set<() => void>();
let version = 0;
const publish = () => { version += 1; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };

// The command menu's own Ctrl+K closes it; anywhere else in an overlay, keys belong to that overlay.
const insideOtherOverlay = (event: KeyboardEvent) => insideOverlay(event) && !(event.target instanceof Element && event.target.closest('[data-command-menu]'));
// Enter on a focused button or link presses it, as the browser does.
const pressesControl = (event: KeyboardEvent) => event.key === 'Enter' && event.target instanceof Element &&
  Boolean(event.target.closest('button, a, [role="button"], [role="link"]'));

function useBindings(commands: { current: Command[] }, list: Command[], anywhere: boolean) {
  const bound = list.filter((command) => command.keys && Boolean(command.anywhere) === anywhere);
  const find = (hotkey: string) => commands.current.find((command) => command.keys?.toLowerCase() === hotkey && Boolean(command.anywhere) === anywhere);
  // One-key shortcuts follow the person's preference (`keysWork`); the menu and its hints follow the same rule.
  const allowed = (command?: Command) => Boolean(command?.keys && keysWork(command.keys));
  useHotkeys(bound.map(({ keys }) => keys).join(','), (event, hotkey) => {
    const command = find(hotkey.hotkey);
    if (allowed(command) && !(anywhere ? insideOtherOverlay(event) : insideOverlay(event))) command!.run();
  }, {
    enabled: bound.length > 0, enableOnFormTags: anywhere, enableOnContentEditable: anywhere,
    // A key that's off leaves the browser's own use of it alone.
    preventDefault: (_event, hotkey) => allowed(find(hotkey.hotkey)),
    ignoreEventWhen: (event) => event.defaultPrevented || (!anywhere && (insideOverlay(event) || pressesControl(event))),
  });
}

/** Registers a screen's commands while it is shown, and binds their keys. */
export function useCommands(source: string, commands: Command[]) {
  const latest = useRef(commands);
  latest.current = commands;
  const shape = commands.map(({ id, label, keys, hidden, group, icon, logo }) => [id, label, keys, hidden, group, icon, logo].join('|')).join('\n');
  useEffect(() => {
    sources.set(source, latest);
    publish();
    return () => { sources.delete(source); publish(); };
  }, [source, shape]);
  useBindings(latest, commands, false);
  useBindings(latest, commands, true);
}

/** Runs a registered command by id, with the code its screen has now. */
export function runCommand(id: string) {
  for (const commands of sources.values()) commands.current.find((command) => command.id === id)?.run();
}

/** The registered commands in menu order, while `active` (so a closed menu doesn't re-render on every change). */
export function useCommandSections(active: boolean, filter: (command: Command) => boolean = () => true): { heading: CommandGroup; commands: Command[] }[] {
  useSyncExternalStore(active ? subscribe : noSubscription, () => active ? version : 0);
  if (!active) return [];
  const all = [...sources.values()].flatMap(({ current }) => current).filter(filter);
  return commandGroups.map((heading) => ({ heading, commands: all.filter(({ group }) => group === heading) }));
}
const noSubscription = () => () => {};

/** Which command overlay is open: the menu (Ctrl+K) or the shortcut sheet (?). Anything can open either. */
export const useCommandOverlay = create<{
  open?: 'menu' | 'shortcuts'; returnFocus?: (event: Event) => void; show: (open?: 'menu' | 'shortcuts') => void;
}>((set, get) => ({
  show: (open) => set({ open, returnFocus: open && open !== get().open ? focusOpener() : get().returnFocus }),
}));
