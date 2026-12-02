import type { ReactNode } from 'react';
import {
  ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuLabel, ContextMenuSeparator, ContextMenuSub, ContextMenuSubContent,
  ContextMenuSubTrigger, ContextMenuTrigger, Icon, Keys, Logo,
} from '@reno/ui';
import { claimNotes, providerNames, serviceOf, type Action } from '@reno/core';
import type { AttentionAction } from '../hooks/use-attention-flag';
import { buildSnoozeOptions, type SnoozeOption } from '../hooks/use-snooze';

export type ItemContextMenuHandlers = {
  selectionCount: number;
  selected: boolean;
  onToggleReviewed: () => void;
  onReviewSelected?: () => void;
  onToggleSelect: () => void;
  onSnooze: (option: SnoozeOption) => void;
  onWake: () => void;
  onCopyLink: () => void;
  /** Add to (or take out of) Needs attention by hand, where that means something (use-attention-flag.ts). */
  attention?: AttentionAction;
};

function safeExternalUrl(item: Action): string | undefined {
  const url = item.refs.url;
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

function externalLabel(item: Action): string {
  const name = item.app === 'github' || item.app === 'linear' || item.app === 'slack' || item.app === 'vercel' || item.app === 'sentry'
    ? providerNames[item.app]
    : undefined;
  return name ? `Open in ${name}` : 'Open the link';
}

/**
 * A row's right-click menu: review, select, snooze, add to Needs attention, copy its link, and open it where it happened. On a row that is part
 * of a selection of several, it acts on the whole selection. It looks like every other menu (the primitives share the
 * menu look), and the row takes focus when it opens, so focus comes back to it when the menu closes.
 */
export function ItemContextMenu({ item, handlers, children }: {
  item: Action;
  handlers: ItemContextMenuHandlers;
  children: ReactNode;
}) {
  const bulkMode = handlers.selected && handlers.selectionCount > 1;
  const checking = !bulkMode && (item.claimNote === claimNotes.checking || item.claimState === 'checking');
  const snoozeOptions = buildSnoozeOptions({ earliestAt: bulkMode ? undefined : item.at, checking });
  const external = !bulkMode ? safeExternalUrl(item) : undefined;

  return <ContextMenu modal={false}>
    <ContextMenuTrigger asChild onContextMenu={(event) => (event.currentTarget as HTMLElement).focus({ preventScroll: true })}>{children}</ContextMenuTrigger>
    <ContextMenuContent aria-label={bulkMode ? `${handlers.selectionCount} selected items` : 'Item actions'}>
      {bulkMode && <ContextMenuLabel>{handlers.selectionCount} selected</ContextMenuLabel>}

      {bulkMode && handlers.onReviewSelected
        ? <ContextMenuItem onSelect={handlers.onReviewSelected}>
          <Icon name="checks" size={14}/>Mark {handlers.selectionCount} reviewed<Keys keys="shift+e" spoken={false} className="menuKeys"/>
        </ContextMenuItem>
        : <ContextMenuItem onSelect={handlers.onToggleReviewed}>
          <Icon name={item.reviewed ? 'undo' : 'check'} size={14}/>{item.reviewed ? 'Mark as not reviewed' : 'Mark reviewed'}<Keys keys="e" spoken={false} className="menuKeys"/>
        </ContextMenuItem>}

      <ContextMenuItem onSelect={handlers.onToggleSelect}>
        <Icon name="select" size={14}/>{handlers.selected ? 'Deselect' : 'Select'}<Keys keys="x" spoken={false} className="menuKeys"/>
      </ContextMenuItem>

      <ContextMenuSub>
        <ContextMenuSubTrigger><Icon name="snooze" size={14}/>{bulkMode ? `Snooze ${handlers.selectionCount} items` : 'Snooze'}</ContextMenuSubTrigger>
        <ContextMenuSubContent>
          <ContextMenuLabel>Back in Needs attention</ContextMenuLabel>
          {snoozeOptions.map((option) => <ContextMenuItem key={option.id} disabled={option.disabled} onSelect={() => handlers.onSnooze(option)}>
            <span className="grow">{option.label}</span><span className="text-ink-3">{option.detail}</span>
          </ContextMenuItem>)}
        </ContextMenuSubContent>
      </ContextMenuSub>

      {!bulkMode && item.snoozed && <ContextMenuItem onSelect={handlers.onWake}><Icon name="bell" size={14}/>Wake now</ContextMenuItem>}
      {!bulkMode && handlers.attention && <ContextMenuItem onSelect={handlers.attention.run}>
        <Icon name={handlers.attention.icon} size={14}/>{handlers.attention.label}
      </ContextMenuItem>}

      {!bulkMode && <>
        <ContextMenuSeparator/>
        <ContextMenuItem onSelect={handlers.onCopyLink}><Icon name="link" size={14}/>Copy review link</ContextMenuItem>
        {external && <ContextMenuItem asChild>
          <a href={external} target="_blank" rel="noreferrer"><Logo name={serviceOf(item)} size={14}/>{externalLabel(item)}</a>
        </ContextMenuItem>}
      </>}
    </ContextMenuContent>
  </ContextMenu>;
}
