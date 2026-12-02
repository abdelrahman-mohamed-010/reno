import type { MouseEvent } from 'react';
import { Link, useLocation, useMatch, useResolvedPath } from 'react-router';
import {
  ariaKeys, BadgedGlyph, Button, Disclosure, DisclosureContent, DisclosureTrigger, Field, Form, FormActions, Hint, Icon, IconButton, Input, Keys, Logo,
  Menu, MenuContent, MenuItem, MenuPortal, MenuTrigger, Modal, StatusDot,
  type IconName,
} from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import { WorkspacePicker } from '@/features/workspaces';
import { readableError } from '@/lib/feedback';
import { routes, settingsRoutes, workflowRoutes, workspaceHref } from '@/lib/routing';
import type { ViewGlyph } from '@/lib/views';
import { useWorkspace } from '@/lib/workspace';
import { useSavedViews } from '../hooks/use-saved-views';
import { AccountMenu } from './account-menu';

// Every setting lives here, in the order activity flows: where it comes from, what is kept, what Reno does with it.
const settingsSections = [
  { value: settingsRoutes.profile, label: 'Workspace profile', icon: 'workspace' },
  { value: settingsRoutes.devices, label: 'Devices', icon: 'laptop' },
  { value: settingsRoutes.integrations, label: 'Integrations', icon: 'plug' },
  { value: settingsRoutes.rules, label: 'Capture and claims', icon: 'captureRules' },
  { value: workflowRoutes.settings, label: 'Automation', icon: 'zap' },
] satisfies { value: string; label: string; icon: IconName }[];

function NavItem({ href, icon, logo, badge, children, count, hot, trailing, end = true, active, keys }: {
  href: string; icon?: IconName; logo?: string; children: string;
  /** A small state on the icon's corner, such as a saved view's "claims that didn't match". */
  badge?: ViewGlyph['badge']; count?: number | string; hot?: boolean; trailing?: string[]; end?: boolean;
  /** The G-sequence that goes here, shown on hover. */
  keys?: string;
  /** Overrides React Router's own matching, for an item that owns some paths under it but not others. */
  active?: boolean;
}) {
  // A plain link matched here, not NavLink: a tooltip can wrap it, and `active` can override the match (a saved view on /all, say).
  const matched = Boolean(useMatch({ path: useResolvedPath(href).pathname, end }));
  const current = active ?? matched;
  const link = <Link className={`navItem ${hot ? 'hot' : ''} ${current ? 'active' : ''}`} aria-current={current ? 'page' : undefined} to={href}>
    <BadgedGlyph logo={logo} icon={icon} badge={badge} size={15}/>
    <span>{children}</span>{count !== undefined && <span className="navCount">{count}</span>}
    {/* Logos sit where counts do, so labels stay aligned with every other row. */}
    {trailing && <span className="navLogos" aria-hidden>{trailing.map((name) => <Logo key={name} name={name} size={13}/>)}</span>}
  </Link>;
  return keys ? <Hint label={`Go to ${children}`} keys={keys} side="right">{link}</Hint> : link;
}

function SettingsMenu({ active }: { active: boolean }) {
  const { workspaceId } = useWorkspace();
  return <Disclosure defaultOpen>
    <DisclosureTrigger asChild>
      <Button variant="ghost" data-route-active={active || undefined} className="navItem group w-full justify-start font-normal">
        <Icon name="settings" size={15}/><span>Settings</span>
        <span className="ml-auto text-ink-3 transition-transform duration-150 group-data-[state=open]:rotate-90"><Icon name="right" size={14}/></span>
      </Button>
    </DisclosureTrigger>
    <DisclosureContent role="group" aria-label="Settings pages" className="settingsContent">
      <div className="my-1 ml-[13px] border-l border-line pl-2">
        {settingsSections.map(({ value, label, icon }) => <NavItem key={value} href={workspaceHref(value, workspaceId)} icon={icon}>{label}</NavItem>)}
      </div>
    </DisclosureContent>
  </Disclosure>;
}

export function Sidebar({ open, onClose, onNavigate, onPickWorkspace, onCreate, workspaces, onSearch, inSettings, dark, toggleTheme }: {
  open: boolean; onClose: () => void; onNavigate: () => void; onPickWorkspace: (id: string) => void; onCreate: (id: string) => void;
  workspaces: WorkspaceOption[];
  /** Opens the command menu, which searches activity, sessions and commands. */
  onSearch: () => void;
  inSettings: boolean; dark: boolean; toggleTheme: () => void;
}) {
  const { snapshot, workspace, workspaceId, toast } = useWorkspace();
  // Workflows owns the list and each workflow's editor and runs, but not the Runs, Templates and Settings pages.
  const { pathname } = useLocation();
  const saved = useSavedViews();
  const inWorkflows = /^\/workflows(?:\/(?!(?:runs|templates|settings)(?:\/|$))[^/]+.*)?$/.test(pathname);
  const overview = snapshot.unread;
  const attention = overview?.attention ?? 0;
  const count = (value: number) => value ? overview?.partial ? `${value}+` : value : undefined;
  const collectorLinked = snapshot.machines.some((machine) => !machine.revokedAt);
  const pageUrl = (href: string) => workspaceHref(href, workspaceId);
  const closeOnLink = (event: MouseEvent) => {
    if (event.target instanceof Element && event.target.closest('a')) onNavigate();
  };
  return <aside className={`sidebar ${open ? 'open' : ''}`} aria-label="Main navigation">
    <div className="flex items-center gap-(--space-2)">
      <WorkspacePicker workspaces={workspaces} active={workspace} onSelect={onPickWorkspace} onCreate={onCreate}
        onError={(error) => toast(readableError(error))}/>
      {!collectorLinked && <Hint label="No agent linked: link Claude Code, Cursor or Codex CLI to capture activity" side="right">
        <Link className="collectorDot" to={pageUrl(routes.onboarding)} aria-label="No agent linked. Link Claude Code, Cursor or Codex CLI" onClick={onNavigate}><StatusDot/></Link>
      </Hint>}
      <IconButton className="mobileOnly" icon="x" label="Close navigation" onClick={onClose}/>
    </div>
    <div className="sidebarActions">
      <Button variant="ghost" className="searchTrigger" aria-keyshortcuts={ariaKeys('mod+k')} onClick={onSearch}>
        <Icon name="search" size={15}/><span>Search</span><Keys keys="mod+k" spoken={false}/>
      </Button>
      <IconButton boxed icon={dark ? 'sun' : 'moon'} label="Dark mode" aria-pressed={dark} onClick={toggleTheme}/>
    </div>
    <nav className="nav" aria-label="Workspace" onClick={closeOnLink}>
      <NavItem href={pageUrl(routes.inbox)} icon="attention" count={count(attention)}
        hot={attention > 0} keys="g>i" active={saved.viewOpen ? false : undefined}>Needs attention</NavItem>
      {/* Only Needs attention has a count: it's the queue. Everything agents did isn't a to-do list. */}
      <NavItem href={pageUrl(routes.all)} icon="layers" keys="g>a" active={saved.viewOpen ? false : undefined}>All actions</NavItem>
      {saved.views.length > 0 && <>
        <div className="navLabel">Views</div>
        {saved.views.map((view) => <div key={view.id} className="viewItem">
          <NavItem href={view.href} logo={view.glyph.logo} icon={view.glyph.icon} badge={view.glyph.badge} active={view.active}>{view.name}</NavItem>
          <Menu modal={false}>
            <MenuTrigger asChild>
              <Button variant="ghost" className="uiIconButton viewMore" aria-label={`${view.name} options`}><Icon name="moreHorizontal" size={14}/></Button>
            </MenuTrigger>
            <MenuPortal><MenuContent align="start" side="right" sideOffset={4} className="uiSelectContent min-w-40">
              <MenuItem className="uiSelectItem" onSelect={() => saved.startRename(view)}><Icon name="edit" size={14}/>Rename</MenuItem>
              <MenuItem className="uiSelectItem" onSelect={() => void saved.remove(view)}><Icon name="trash" size={14}/>Delete</MenuItem>
            </MenuContent></MenuPortal>
          </Menu>
        </div>)}
      </>}
      <div className="navLabel">Automate</div>
      <NavItem href={pageUrl(routes.workflows)} icon="workflow" end={false} active={inWorkflows} keys="g>w">Workflows</NavItem>
      <NavItem href={pageUrl(workflowRoutes.allRuns)} icon="history" keys="g>r">Runs</NavItem>
      <NavItem href={pageUrl(workflowRoutes.templates)} icon="templates" keys="g>t">Templates</NavItem>
      <div className="navLabel">Setup</div>
      <SettingsMenu active={inSettings}/>
      <NavItem href={pageUrl(routes.onboarding)} icon="link" trailing={['claude', 'cursor', 'codex']}>Link agents</NavItem>
    </nav>
    <nav className="shrink-0 pt-(--space-2)" aria-label="Help" onClick={closeOnLink}>
      <NavItem href={pageUrl(routes.docs)} icon="book" end={false}>Docs</NavItem>
    </nav>
    <div className="mt-(--space-4) shrink-0 border-t border-line pt-(--space-2)">
      <AccountMenu user={snapshot.user}/>
    </div>
    <Modal open={Boolean(saved.renaming)} onOpenChange={(next) => { if (!next) saved.cancelRename(); }} onCloseAutoFocus={saved.returnFocus} title="Rename view" description="Its filters stay the same.">
      <Form onSubmit={saved.submitRename}>
        <Field label="Name"><Input value={saved.renaming?.name ?? ''} maxLength={48} autoFocus onChange={(event) => saved.setName(event.target.value)}/></Field>
        <FormActions><Button onClick={saved.cancelRename}>Cancel</Button><Button type="submit" variant="primary" disabled={!saved.renaming?.name.trim()}>Save</Button></FormActions>
      </Form>
    </Modal>
  </aside>;
}
