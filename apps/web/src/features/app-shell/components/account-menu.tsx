import { ariaKeys, Avatar, Button, Confirm, Icon, Keys, Menu, MenuContent, MenuItem, MenuLabel, MenuPortal, MenuSeparator, MenuTrigger, Modal } from '@reno/ui';
import type { Snapshot } from '@reno/core';
import type { Toast } from '@/lib/feedback';
import { useAccountMenu } from '../hooks/use-account-menu';

export function AccountMenu({ user, toast }: {
  user: Snapshot['user']; toast: Toast;
}) {
  const { accountOpen, setAccountOpen, trigger, name, signOut, deleteData, showCommands, showShortcuts } = useAccountMenu(user, toast);
  return <>
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Button ref={trigger} variant="ghost" aria-label="Account menu" className="min-h-[34px] w-full justify-start gap-(--space-4) px-(--space-3) text-left data-[state=open]:bg-hover">
          <Avatar name={name} appearance="account" decorative fallback={<Icon name="user" size={14}/>}/>
          <span className="grow truncate text-ink">{name}</span><span className="shrink-0 text-ink-3"><Icon name="switcher" size={14}/></span>
        </Button>
      </MenuTrigger>
      <MenuPortal>
        <MenuContent align="start" side="top" sideOffset={5} collisionPadding={8}
          onCloseAutoFocus={(event) => { if (accountOpen) event.preventDefault(); }}
          className="z-50 w-(--radix-dropdown-menu-trigger-width) rounded-(--radius-frame) border border-line bg-panel p-1 text-ink shadow-(--shadow)">
          {user?.login && <MenuLabel className="truncate px-2 py-1.5 text-sm text-ink-3">{user.login}</MenuLabel>}
          <MenuItem className="uiSelectItem" onSelect={() => setAccountOpen(true)}><Icon name="user" size={15}/>Account settings</MenuItem>
          <MenuSeparator className="my-1 border-t border-line"/>
          <MenuItem className="uiSelectItem" onSelect={showCommands} aria-keyshortcuts={ariaKeys('mod+k')}>
            <Icon name="command" size={15}/>Command menu<Keys keys="mod+k" className="menuKeys"/>
          </MenuItem>
          <MenuItem className="uiSelectItem" onSelect={showShortcuts} aria-keyshortcuts={ariaKeys('shift+slash')}>
            <Icon name="keyboard" size={15}/>Keyboard shortcuts<Keys keys="shift+slash" className="menuKeys"/>
          </MenuItem>
          <MenuSeparator className="my-1 border-t border-line"/>
          <MenuItem className="uiSelectItem" onSelect={signOut}><Icon name="logout" size={15}/>Sign out</MenuItem>
        </MenuContent>
      </MenuPortal>
    </Menu>
    <Modal open={accountOpen} onOpenChange={setAccountOpen} title="Account settings" description="Manage your personal Reno account."
      onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }}>
      {user?.login && <dl className="mb-(--space-8) grid gap-(--space-1) border-b border-line pb-(--space-8)">
        <dt className="text-ink-3">Email</dt><dd className="wrap-anywhere font-medium">{user.login}</dd>
      </dl>}
      <div className="flex flex-wrap items-center justify-between gap-(--space-4)">
        <div className="flex-1 basis-48"><strong>Account data</strong><p className="mb-0!">Remove activity, preferences, and integrations across all your workspaces.</p></div>
        <Confirm label="Delete my data" description="This permanently deletes data from every workspace on your account and revokes all machine links."
          onConfirm={deleteData}/>
      </div>
    </Modal>
  </>;
}
