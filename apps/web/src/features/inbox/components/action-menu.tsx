import { Button, Icon, Keys, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger } from '@reno/ui';
import type { useActionMenu } from '../hooks/use-action-menu';

export function ActivityActionsMenu({ menu, source }: { menu: ReturnType<typeof useActionMenu>; source?: { href: string; label: string } }) {
  const { copyLink, copyContent, copyPrompt } = menu;
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button size="sm" variant="ghost" className="uiIconButton" aria-label="More action options"><Icon name="more" size={15}/></Button>
    </MenuTrigger>
    <MenuPortal>
      <MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-52">
        <MenuItem className="uiSelectItem" onSelect={copyPrompt} disabled={!copyPrompt} aria-keyshortcuts="C">
          <Icon name="terminal" size={14}/>Copy prompt<Keys keys="c" className="menuKeys"/>
        </MenuItem>
        <MenuItem className="uiSelectItem" onSelect={copyLink}><Icon name="link" size={14}/>Copy review link</MenuItem>
        {copyContent && <MenuItem className="uiSelectItem" onSelect={copyContent}><Icon name="copy" size={14}/>Copy captured text</MenuItem>}
        {source && <MenuItem className="uiSelectItem" asChild aria-keyshortcuts="O">
          <a href={source.href} target="_blank" rel="noreferrer"><Icon name="external" size={14}/>{source.label}<Keys keys="o" className="menuKeys"/></a>
        </MenuItem>}
      </MenuContent>
    </MenuPortal>
  </Menu>;
}
