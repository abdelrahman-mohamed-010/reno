import { ariaKeys, Avatar, Button, Icon, Keys, Menu, MenuContent, MenuItem, MenuLabel, MenuPortal, MenuSeparator, MenuTrigger } from '@reno/ui';
import type { Snapshot } from '@reno/core';
import { useAccountMenu } from '../hooks/use-account-menu';

/** Who's signed in, and the way to their own settings. Workspace settings are in the sidebar. */
export function AccountMenu({ user }: { user: Snapshot['user'] }) {
  const { name, signOut, openAccount, showShortcuts } = useAccountMenu(user);
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button variant="ghost" aria-label="Account menu" className="min-h-[34px] w-full justify-start gap-(--space-4) px-(--space-3) text-left data-[state=open]:bg-hover">
        <Avatar name={name} appearance="account" decorative fallback={<Icon name="user" size={14}/>}/>
        <span className="grow truncate text-ink">{name}</span><span className="shrink-0 text-ink-3"><Icon name="switcher" size={14}/></span>
      </Button>
    </MenuTrigger>
    <MenuPortal>
      <MenuContent align="start" side="top" sideOffset={5} collisionPadding={8}
        className="z-50 w-(--radix-dropdown-menu-trigger-width) rounded-(--radius-frame) border border-line bg-panel p-1 text-ink shadow-(--shadow)">
        {user?.login && <MenuLabel className="truncate px-2 py-1.5 text-sm text-ink-3">{user.login}</MenuLabel>}
        <MenuItem className="uiSelectItem" onSelect={openAccount}><Icon name="user" size={15}/>Account settings</MenuItem>
        <MenuItem className="uiSelectItem" onSelect={showShortcuts} aria-keyshortcuts={ariaKeys('shift+slash')}>
          <Icon name="keyboard" size={15}/>Keyboard shortcuts<Keys keys="shift+slash" spoken={false} className="menuKeys"/>
        </MenuItem>
        <MenuSeparator className="my-1 border-t border-line"/>
        <MenuItem className="uiSelectItem" onSelect={signOut}><Icon name="logout" size={15}/>Sign out</MenuItem>
      </MenuContent>
    </MenuPortal>
  </Menu>;
}
