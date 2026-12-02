import { Link } from 'react-router';
import { ariaKeys, Button, Icon, Keys, Logo, Menu, MenuContent, MenuItem, MenuPortal, MenuSeparator, MenuTrigger, type IconName } from '@reno/ui';
import type { Capability, CapabilityFix } from '@reno/core';
import type { useActionMenu } from '../hooks/use-action-menu';
import type { AttentionAction } from '../hooks/use-attention-flag';
import { canRun } from '../hooks/use-capabilities';

/** Edit or Load, with whether it can run (`can`). */
export type MenuAction = { label: string; icon: IconName; can: Capability; run: () => void; fixHref: (fix: CapabilityFix) => string };

function Why({ title, reason }: { title: string; reason?: string }) {
  return <span className="grid min-w-0 gap-0.5 whitespace-normal">
    <span>{title}</span>
    {reason && <span className="text-[length:var(--text-xs)] text-ink-3">{reason}</span>}
  </span>;
}

/**
 * Edit or Load in a menu: it runs, or it shows disabled with its one-line reason, followed by its fix (Integrations) or a
 * link to do it at the provider. Hidden only when there's nothing to do for this kind of item. `except`: a link the menu
 * already has, such as "Open comment in GitHub", so it isn't listed twice.
 */
export function CapabilityItem({ action, except }: { action?: MenuAction; except?: string }) {
  if (!action || action.can.status === 'none') return null;
  const { label, icon, can, run, fixHref } = action;
  if (canRun(can)) return <MenuItem className="uiSelectItem" onSelect={run}><Icon name={icon} size={14}/>{label}</MenuItem>;
  return <>
    <MenuItem className="uiSelectItem items-start" disabled><Icon name={icon} size={14}/><Why title={label} reason={can.reason}/></MenuItem>
    {can.fix && <MenuItem className="uiSelectItem" asChild>
      <Link to={fixHref(can.fix)}><Icon name="settings" size={14}/>{can.fix.label}</Link>
    </MenuItem>}
    {can.open && can.open.url !== except && <MenuItem className="uiSelectItem" asChild>
      <a href={can.open.url} target="_blank" rel="noreferrer"><Icon name="external" size={14}/>{can.open.label}</a>
    </MenuItem>}
  </>;
}

/**
 * The item's menu: copying and opening it where it is. In the top bar it is as it always was; in the bar at the bottom
 * it also lists Edit and Load (with why they can't run).
 */
export function ActivityActionsMenu({ menu, source, service, edit, load, copyText, review, attention }: {
  menu: ReturnType<typeof useActionMenu>; source?: { href: string; label: string };
  /** Whose logo marks "Open in …". */
  service: string;
  edit?: MenuAction; load?: MenuAction;
  /** Copies the comment loaded from GitHub or Linear, when Reno didn't capture its text. */
  copyText?: () => void;
  /** Opening an item marks it reviewed; this takes the mark off again (or puts it on before then). E does the same. */
  review?: { reviewed: boolean; toggle: () => void };
  /** Add to (or take out of) Needs attention by hand, where that means something (use-attention-flag.ts). */
  attention?: AttentionAction;
}) {
  const { copyLink, copyContent, copyPrompt } = menu;
  const changes = [edit, load].some((action) => action && action.can.status !== 'none');
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button size="sm" variant="ghost" className="uiIconButton" aria-label="More action options">
        <Icon name="more" size={15}/>
      </Button>
    </MenuTrigger>
    <MenuPortal>
      <MenuContent align="end" side="bottom" sideOffset={4} className="uiSelectContent min-w-52 max-w-80">
        {review && <>
          <MenuItem className="uiSelectItem" onSelect={review.toggle} aria-keyshortcuts={ariaKeys('e')}>
            <Icon name={review.reviewed ? 'undo' : 'check'} size={14}/>{review.reviewed ? 'Mark as not reviewed' : 'Mark reviewed'}
            <Keys keys="e" spoken={false} className="menuKeys"/>
          </MenuItem>
          {attention && <MenuItem className="uiSelectItem" onSelect={attention.run}><Icon name={attention.icon} size={14}/>{attention.label}</MenuItem>}
          <MenuSeparator className="my-1 border-t border-line"/>
        </>}
        <CapabilityItem action={edit}/>
        <CapabilityItem action={load}/>
        {changes && <MenuSeparator className="my-1 border-t border-line"/>}
        <MenuItem className="uiSelectItem" onSelect={copyPrompt} disabled={!copyPrompt} aria-keyshortcuts={ariaKeys('c')}>
          <Icon name="terminal" size={14}/>Copy prompt<Keys keys="c" spoken={false} className="menuKeys"/>
        </MenuItem>
        <MenuItem className="uiSelectItem" onSelect={copyLink}><Icon name="link" size={14}/>Copy review link</MenuItem>
        {copyContent ? <MenuItem className="uiSelectItem" onSelect={copyContent}><Icon name="copy" size={14}/>Copy captured text</MenuItem>
          : copyText && <MenuItem className="uiSelectItem" onSelect={copyText}><Icon name="copy" size={14}/>Copy text</MenuItem>}
        {source && <MenuItem className="uiSelectItem" asChild aria-keyshortcuts={ariaKeys('o')}>
          <a href={source.href} target="_blank" rel="noreferrer"><Logo name={service} size={14}/>{source.label}<Keys keys="o" spoken={false} className="menuKeys"/></a>
        </MenuItem>}
      </MenuContent>
    </MenuPortal>
  </Menu>;
}
