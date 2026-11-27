import type { Action } from '@reno/core';
import { useCommands, type Command } from '@/lib/commands';
import { useWorkspace } from '@/lib/workspace';
import type { useActionMenu } from './use-action-menu';
import type { useItemNote } from './use-item-note';
import type { useSnooze } from './use-snooze';
import type { useUndo } from './use-undo';

/** The keys and commands for the item being reviewed. */
export function useItemCommands({ item, advance, onReview, onMove, onShow, note, undo, menu, snooze, source }: {
  item?: Action;
  /** E also opens the next item to review, as in the inbox. */
  advance?: boolean;
  onReview: () => void;
  /** J and K, where there's a list to move through. */
  onMove?: (amount: number) => void;
  /** Brings the item into view on a phone, where the list covers it. */
  onShow?: () => void;
  note: ReturnType<typeof useItemNote>; undo?: ReturnType<typeof useUndo>; menu?: ReturnType<typeof useActionMenu>; snooze?: ReturnType<typeof useSnooze>;
  source?: { href: string; label: string };
}) {
  const { toast } = useWorkspace();
  const commands: Command[] = !item ? [] : [
    { id: 'item.review', group: 'This item', icon: item.reviewed ? 'check' : 'good', keys: 'e', keywords: ['done', 'archive'],
      label: item.reviewed ? 'Unmark reviewed' : advance ? 'Mark reviewed and open the next' : 'Mark reviewed', run: onReview },
    ...onMove ? [
      { id: 'item.next', group: 'This item', label: 'Next item', icon: 'down', keys: 'j', run: () => onMove(1) },
      { id: 'item.previous', group: 'This item', label: 'Previous item', icon: 'up', keys: 'k', run: () => onMove(-1) },
      // The arrow keys move through the list too, like J and K. The menu lists J and K only.
      { id: 'item.nextArrow', group: 'This item', label: 'Next item', keys: 'arrowdown', hidden: true, run: () => onMove(1) },
      { id: 'item.previousArrow', group: 'This item', label: 'Previous item', keys: 'arrowup', hidden: true, run: () => onMove(-1) },
    ] satisfies Command[] : [],
    { id: 'item.note', group: 'This item', label: note.text ? 'Edit your note' : 'Add a note', icon: 'note', keys: 'n',
      run: () => { onShow?.(); note.edit(); } },
    ...undo ? [{ id: 'item.undo', group: 'This item', label: undo.plan ? `Undo: ${undo.plan.label.toLowerCase()}` : 'Undo', icon: 'undo', keys: 'u',
      // U still says why an action can't be undone; the menu lists Undo only when it can run.
      keywords: ['delete', 'close', 'revert', 'reopen', 'unresolve'], hidden: !undo.plan, run: () => { onShow?.(); undo.ask(); } } satisfies Command] : [],
    { id: 'item.source', group: 'This item', label: source?.label ?? 'Open where it happened', icon: 'external', keys: 'o',
      keywords: ['github', 'slack', 'linear', 'sentry', 'vercel', 'source'],
      run: () => source ? void window.open(source.href, '_blank', 'noopener,noreferrer') : toast('Reno has no link to where this happened.') },
    ...snooze ? [
      { id: 'item.snooze', group: 'This item', label: item.snoozed ? 'Change the snooze' : 'Snooze…', icon: 'snooze', keys: 'h',
        keywords: ['later', 'remind', 'hide', 'checks'], run: () => { onShow?.(); snooze.setOpen(true); } },
      ...item.snoozed ? [{ id: 'item.wake', group: 'This item', label: 'Wake it now', icon: 'bell', keys: 'shift+h', run: snooze.wake } satisfies Command] : [],
    ] satisfies Command[] : [],
    ...menu ? [
      { id: 'item.prompt', group: 'This item', label: 'Copy prompt', icon: 'terminal', keys: 'c', keywords: ['claude', 'recheck'],
        run: () => menu.copyPrompt ? menu.copyPrompt() : toast('The claims are still loading. Try again in a moment.') },
      { id: 'item.link', group: 'This item', label: 'Copy review link', icon: 'link', run: menu.copyLink },
    ] satisfies Command[] : [],
  ];
  useCommands('item', commands);
}
