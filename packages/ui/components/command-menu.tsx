import { useRef } from 'react';
import { Command } from 'cmdk';
import { Dialog } from 'radix-ui';
import { Kbd } from '../primitives/feedback';
import { Icon, Logo, type IconName } from '../primitives/icon';
import { ariaKeys, Keys, shortcutText } from '../primitives/keys';
import { Modal } from '../primitives/dialog';

export type MenuCommand = {
  id: string; label: string; icon?: IconName; logo?: string; keys?: string; keywords?: string[];
  /** Shown whatever is typed, such as "Search activity for …". */
  always?: boolean;
};
export type CommandSection = { heading: string; commands: MenuCommand[] };

/**
 * The command menu (Ctrl+K, ⌘K on a Mac): everything Reno can do from where you are, found by typing. Arrow keys
 * move, Enter runs, Esc closes. Each command shows its own shortcut, so the menu also teaches the keys.
 */
export function CommandMenu({ open, onOpenChange, sections, search, onSearch, onRun }: {
  open: boolean; onOpenChange: (open: boolean) => void; sections: CommandSection[];
  search: string; onSearch: (search: string) => void; onRun: (id: string) => void;
}) {
  // A command decides where focus goes (the note box, a confirm dialog), so focus isn't sent back to where it was.
  const ran = useRef(false);
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="uiOverlay commandOverlay"/>
    <Dialog.Content className="commandMenu" data-command-menu="" aria-describedby={undefined}
      onCloseAutoFocus={(event) => { if (ran.current) event.preventDefault(); ran.current = false; }}>
      <Dialog.Title className="sr-only">Command menu</Dialog.Title>
      <Command label="Commands" loop>
        <div className="commandSearch">
          <Icon name="search" size={16}/>
          <Command.Input value={search} onValueChange={onSearch} placeholder="Type a command or search…"/>
        </div>
        <Command.List className="commandList">
          <Command.Empty className="commandEmpty">No commands match “{search}”.</Command.Empty>
          {sections.filter(({ commands }) => commands.length).map(({ heading, commands }) => <Command.Group key={heading} heading={heading} forceMount={commands.some(({ always }) => always) || undefined}>
            {commands.map((command) => <Command.Item key={command.id} className="commandItem" value={`${heading}: ${command.label}`}
              keywords={command.keywords} forceMount={command.always} aria-keyshortcuts={ariaKeys(command.keys)} onSelect={() => { ran.current = true; onRun(command.id); }}>
              <span className="commandIcon">{command.logo ? <Logo name={command.logo} size={15}/> : <Icon name={command.icon ?? 'right'} size={15}/>}</span>
              <span className="commandLabel">{command.label}</span>
              {command.keys && <Keys keys={command.keys}/>}
            </Command.Item>)}
          </Command.Group>)}
        </Command.List>
        <footer className="commandFoot" aria-hidden="true">
          <span><Kbd>↑</Kbd><Kbd>↓</Kbd> Move</span><span><Kbd>↵</Kbd> Run</span><span><Kbd>Esc</Kbd> Close</span>
        </footer>
      </Command>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

/** Every shortcut that works where you are, grouped like the command menu. Opens with ?. */
export function ShortcutSheet({ open, onOpenChange, sections }: {
  open: boolean; onOpenChange: (open: boolean) => void; sections: CommandSection[];
}) {
  // Focus the sheet itself, not its close button: it's read, not filled in.
  return <Modal open={open} onOpenChange={onOpenChange} className="shortcutSheet" title="Keyboard shortcuts"
    onOpenAutoFocus={(event) => { event.preventDefault(); (event.currentTarget as HTMLElement | null)?.focus(); }}
    description={`These work anywhere outside a text box. Press ${shortcutText('mod+k')} to search every command.`}>
    <div className="shortcutSections">
      {sections.filter(({ commands }) => commands.some(({ keys }) => keys)).map(({ heading, commands }) => <section key={heading}>
        <h3>{heading}</h3>
        <ul>{commands.filter(({ keys }) => keys).map(({ id, label, keys }) => <li key={id}><span>{label}</span><Keys keys={keys!}/></li>)}</ul>
      </section>)}
    </div>
  </Modal>;
}
