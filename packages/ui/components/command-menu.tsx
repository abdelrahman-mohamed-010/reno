import type { ReactNode } from 'react';
import { Command } from 'cmdk';
import { Dialog } from 'radix-ui';
import { Chip, Kbd, type Tone } from '../primitives/feedback';
import { Icon, Logo, type IconName } from '../primitives/icon';
import { ariaKeys, Keys, keysWork, shortcutText } from '../primitives/keys';
import { Modal } from '../primitives/dialog';

/** A line in the command menu: a command, an action, a session or a page. */
export type MenuEntry = {
  id: string; label: string;
  /** Character ranges of the label that match what was typed, ends included. */
  marks?: readonly (readonly [number, number])[];
  icon?: IconName; logo?: string;
  /** A session's letter badge, in place of an icon. */
  initial?: string;
  /** A second line: where it happened, or the words that matched. */
  detail?: string;
  /** At the end of the line, such as a time. */
  meta?: string;
  badge?: { label: string; tone: Tone };
  keys?: string;
};
export type MenuSection = { heading: string; entries: MenuEntry[] };
export type CommandSection = { heading: string; commands: { id: string; label: string; keys?: string }[] };

function Marked({ text, marks }: { text: string; marks?: MenuEntry['marks'] }) {
  if (!marks?.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of [...marks].sort((a, b) => a[0] - b[0])) {
    if (start < at) continue;
    if (start > at) parts.push(text.slice(at, start));
    parts.push(<mark key={start}>{text.slice(start, end + 1)}</mark>);
    at = end + 1;
  }
  parts.push(text.slice(at));
  return <>{parts}</>;
}

/**
 * The command menu (Ctrl+K, ⌘K on a Mac, or the search box): your activity, sessions and every command, found by
 * typing, forgiving of typos. Starting with > searches commands only. Each command shows its own shortcut.
 */
export function CommandMenu({ open, onOpenChange, onCloseAutoFocus, sections, search, onSearch, value, onValueChange, onRun, searching, commandsOnly }: {
  open: boolean; onOpenChange: (open: boolean) => void; sections: MenuSection[];
  /** Where focus goes back to on closing, before a chosen command runs. */
  onCloseAutoFocus?: (event: Event) => void;
  search: string; onSearch: (search: string) => void;
  /** The highlighted entry's id. */
  value: string; onValueChange: (value: string) => void;
  onRun: (id: string) => void;
  /** Activity results are on their way. */
  searching: boolean;
  /** The search starts with >, so only commands are listed. */
  commandsOnly: boolean;
}) {
  const shown = sections.filter(({ entries }) => entries.length);
  const empty = searching ? 'Searching your activity…' : `Nothing matches “${search.replace(/^>/, '').trim()}”.`;
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="uiOverlay commandOverlay"/>
    <Dialog.Content className="commandMenu" data-command-menu="" aria-describedby={undefined}
      onCloseAutoFocus={onCloseAutoFocus}>
      <Dialog.Title className="sr-only">Search and commands</Dialog.Title>
      {/* No Vim keys: Ctrl+K closes the menu, as it opened it. */}
      <Command label="Search and commands" loop shouldFilter={false} vimBindings={false} value={value} onValueChange={onValueChange}>
        <div className="commandSearch">
          <Icon name={commandsOnly ? 'command' : 'search'} size={16}/>
          <Command.Input value={search} onValueChange={onSearch}
            placeholder={commandsOnly ? 'Search commands…' : 'Search actions, sessions and commands…'}/>
          {searching && <span className="commandBusy" aria-hidden="true">Searching…</span>}
          {/* Always there, so screen readers hear it change. */}
          <span className="sr-only" role="status">{searching ? 'Searching…' : shown.length ? '' : empty}</span>
        </div>
        <Command.List className="commandList uiScroll">
          {!shown.length && <div className="commandEmpty" aria-hidden="true">{empty}</div>}
          {shown.map(({ heading, entries }) => <Command.Group key={heading} heading={heading}>
            {entries.map((entry) => <Command.Item key={entry.id} className="commandItem" value={entry.id} data-two-line={entry.detail ? '' : undefined}
              aria-keyshortcuts={ariaKeys(entry.keys)} onSelect={() => onRun(entry.id)}>
              <span className="commandIcon">
                {entry.logo ? <Logo name={entry.logo} size={16}/> : entry.initial ? <span className="commandInitial">{entry.initial}</span>
                  : <Icon name={entry.icon ?? 'right'} size={15}/>}
              </span>
              <span className="commandText">
                <span className="commandLabel"><Marked text={entry.label} marks={entry.marks}/></span>
                {entry.detail && <span className="commandDetail">{entry.detail}</span>}
              </span>
              {entry.badge && <Chip tone={entry.badge.tone}>{entry.badge.label}</Chip>}
              {entry.meta && <span className="commandMeta">{entry.meta}</span>}
              {entry.keys && <Keys keys={entry.keys} spoken={!ariaKeys(entry.keys)}/>}
            </Command.Item>)}
          </Command.Group>)}
        </Command.List>
        <footer className="commandFoot" aria-hidden="true">
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> Move</span><span><Kbd>↵</Kbd> Open</span>
          {commandsOnly ? <span>Delete <Kbd>&gt;</Kbd> to search everything</span> : <span><Kbd>&gt;</Kbd> Commands only</span>}
          <span className="commandFootEnd"><Kbd>Esc</Kbd> Close</span>
        </footer>
      </Command>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

/** Every shortcut that works where you are, grouped like the command menu. Opens with ?. */
export function ShortcutSheet({ open, onOpenChange, onCloseAutoFocus, sections }: {
  open: boolean; onOpenChange: (open: boolean) => void; onCloseAutoFocus?: (event: Event) => void; sections: CommandSection[];
}) {
  // Focus the sheet itself, not its close button: it's read, not filled in.
  return <Modal open={open} onOpenChange={onOpenChange} onCloseAutoFocus={onCloseAutoFocus} className="shortcutSheet" title="Keyboard shortcuts"
    onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); }}
    description={`These work anywhere outside a text box. Press ${shortcutText('mod+k')} to search everything.`}>
    <div className="shortcutSections">
      {sections.map(({ heading, commands }) => ({ heading, commands: commands.filter(({ keys }) => keys && keysWork(keys)) }))
        .filter(({ commands }) => commands.length).map(({ heading, commands }) => <section key={heading}>
          <h3>{heading}</h3>
          <ul>{commands.map(({ id, label, keys }) => <li key={id}><span>{label}</span><Keys keys={keys!}/></li>)}</ul>
        </section>)}
    </div>
  </Modal>;
}
