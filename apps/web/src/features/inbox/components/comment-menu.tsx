import { Button, Icon, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger } from '@reno/ui';

export function CommentMenu({ copy, edit, href, sourceLabel, disabled }: {
  copy?: () => void; edit?: () => void; href?: string; sourceLabel: string; disabled: boolean;
}) {
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button type="button" size="sm" variant="ghost" className="uiIconButton !size-6" aria-label="Comment options" disabled={disabled}>
        <Icon name="moreHorizontal" size={16}/>
      </Button>
    </MenuTrigger>
    <MenuPortal><MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-44">
      {edit && <MenuItem className="uiSelectItem" onSelect={edit}><Icon name="edit" size={14}/>Edit</MenuItem>}
      {copy && <MenuItem className="uiSelectItem" onSelect={copy}><Icon name="copy" size={14}/>Copy text</MenuItem>}
      {href && <MenuItem className="uiSelectItem" asChild>
        <a href={href} target="_blank" rel="noreferrer"><Icon name="external" size={14}/>{sourceLabel}</a>
      </MenuItem>}
    </MenuContent></MenuPortal>
  </Menu>;
}
