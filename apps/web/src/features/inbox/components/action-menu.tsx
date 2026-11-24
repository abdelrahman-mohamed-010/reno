import { ariaKeys, Button, Icon, Keys, Logo, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger } from '@reno/ui';
import type { useActionMenu } from '../hooks/use-action-menu';

export function ActivityActionsMenu({ menu, source, service }: {
  menu: ReturnType<typeof useActionMenu>; source?: { href: string; label: string };
  /** Whose logo marks "Open in …". */
  service: string;
}) {
  const { copyLink, copyContent, copyPrompt } = menu;
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button size="sm" variant="ghost" className="uiIconButton" aria-label="More action options"><Icon name="more" size={15}/></Button>
    </MenuTrigger>
    <MenuPortal>
      <MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-52">
        <MenuItem className="uiSelectItem" onSelect={copyPrompt} disabled={!copyPrompt} aria-keyshortcuts={ariaKeys('c')}>
          <Icon name="terminal" size={14}/>Copy prompt<Keys keys="c" spoken={false} className="menuKeys"/>
        </MenuItem>
        <MenuItem className="uiSelectItem" onSelect={copyLink}><Icon name="link" size={14}/>Copy review link</MenuItem>
        {copyContent && <MenuItem className="uiSelectItem" onSelect={copyContent}><Icon name="copy" size={14}/>Copy captured text</MenuItem>}
        {source && <MenuItem className="uiSelectItem" asChild aria-keyshortcuts={ariaKeys('o')}>
          <a href={source.href} target="_blank" rel="noreferrer"><Logo name={service} size={14}/>{source.label}<Keys keys="o" spoken={false} className="menuKeys"/></a>
        </MenuItem>}
      </MenuContent>
    </MenuPortal>
  </Menu>;
}
