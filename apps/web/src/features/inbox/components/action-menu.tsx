import { Button, Icon, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger } from '@reno/ui';
import type { Action } from '@reno/core';
import { useActionMenu } from '../hooks/use-action-menu';
import type { ActionClaims } from '../lib/claims';

export function ActivityActionsMenu({ item, source, claims }: {
  item: Action; source?: { href: string; label: string }; claims?: ActionClaims;
}) {
  const { copyLink, copyContent, copyPrompt } = useActionMenu(item, claims, source?.href);
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button size="sm" variant="ghost" className="uiIconButton" aria-label="More action options"><Icon name="more" size={15}/></Button>
    </MenuTrigger>
    <MenuPortal>
      <MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-44">
        <MenuItem className="uiSelectItem" onSelect={copyPrompt} disabled={!copyPrompt}><Icon name="terminal" size={14}/>Copy prompt</MenuItem>
        <MenuItem className="uiSelectItem" onSelect={copyLink}><Icon name="link" size={14}/>Copy review link</MenuItem>
        {copyContent && <MenuItem className="uiSelectItem" onSelect={copyContent}><Icon name="copy" size={14}/>Copy captured text</MenuItem>}
        {source && <MenuItem className="uiSelectItem" asChild>
          <a href={source.href} target="_blank" rel="noreferrer"><Icon name="external" size={14}/>{source.label}</a>
        </MenuItem>}
      </MenuContent>
    </MenuPortal>
  </Menu>;
}
