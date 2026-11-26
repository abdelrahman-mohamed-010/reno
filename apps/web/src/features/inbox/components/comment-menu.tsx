import { Button, Icon, Logo, Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger } from '@reno/ui';
import { CapabilityItem, type MenuAction } from './action-menu';

/**
 * The comment's or message's own menu, next to it: Edit, Copy and Open the original. Edit runs when it can, and otherwise
 * shows disabled with why and the fix (from `capability`); it's left out only when there's nothing to edit.
 */
export function CommentMenu({ edit, copy, href, sourceLabel, service, disabled, label = 'Comment options' }: {
  edit?: MenuAction; copy?: () => void; href?: string; sourceLabel: string; disabled: boolean; label?: string;
  /** Whose logo marks "Open in …". */
  service: string;
}) {
  const editable = edit && edit.can.status !== 'none';
  if (!editable && !copy && !href) return null;
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button type="button" size="sm" variant="ghost" className="uiIconButton !size-6" aria-label={label} disabled={disabled}>
        <Icon name="moreHorizontal" size={16}/>
      </Button>
    </MenuTrigger>
    <MenuPortal><MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-44 max-w-80">
      <CapabilityItem action={edit} except={href}/>
      {copy && <MenuItem className="uiSelectItem" onSelect={copy}><Icon name="copy" size={14}/>Copy text</MenuItem>}
      {href && <MenuItem className="uiSelectItem" asChild>
        <a href={href} target="_blank" rel="noreferrer"><Logo name={service} size={14}/>{sourceLabel}</a>
      </MenuItem>}
    </MenuContent></MenuPortal>
  </Menu>;
}
