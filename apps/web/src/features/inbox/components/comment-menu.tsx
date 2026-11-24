import { Link } from 'react-router';
import { Button, Icon, Logo, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger } from '@reno/ui';

/** Edit, copy and open the original. `setup` stands in for Edit when a connection is missing, and says which. */
export function CommentMenu({ copy, edit, setup, href, sourceLabel, service, disabled, label = 'Comment options' }: {
  copy?: () => void; edit?: () => void; setup?: { href: string; label: string }; href?: string; sourceLabel: string; disabled: boolean; label?: string;
  /** Whose logo marks "Open in …". */
  service: string;
}) {
  if (!copy && !edit && !setup && !href) return null;
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button type="button" size="sm" variant="ghost" className="uiIconButton !size-6" aria-label={label} disabled={disabled}>
        <Icon name="moreHorizontal" size={16}/>
      </Button>
    </MenuTrigger>
    <MenuPortal><MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-44">
      {edit && <MenuItem className="uiSelectItem" onSelect={edit}><Icon name="edit" size={14}/>Edit</MenuItem>}
      {!edit && setup && <MenuItem className="uiSelectItem" asChild>
        <Link to={setup.href}><Icon name="edit" size={14}/>{setup.label}</Link>
      </MenuItem>}
      {copy && <MenuItem className="uiSelectItem" onSelect={copy}><Icon name="copy" size={14}/>Copy text</MenuItem>}
      {href && <MenuItem className="uiSelectItem" asChild>
        <a href={href} target="_blank" rel="noreferrer"><Logo name={service} size={14}/>{sourceLabel}</a>
      </MenuItem>}
    </MenuContent></MenuPortal>
  </Menu>;
}
