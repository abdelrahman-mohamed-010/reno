import type { MouseEvent } from 'react';
import { Link, NavLink, useLocation, useMatch, useResolvedPath } from 'react-router';
import {
  ariaKeys, Button, Disclosure, DisclosureContent, DisclosureTrigger, Hint, Icon, IconButton, Keys, Logo, StatusDot,
  type IconName,
} from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import { WorkspacePicker } from '@/features/workspaces';
import { readableError } from '@/lib/feedback';
import { routes, settingsRoutes, workflowRoutes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { AccountMenu } from './account-menu';

// Every setting lives here, in the order activity flows: where it comes from, what is kept, what Reno does with it.
const settingsSections = [
  { value: settingsRoutes.profile, label: 'Workspace profile', icon: 'workspace' },
  { value: settingsRoutes.devices, label: 'Devices', icon: 'laptop' },
  { value: settingsRoutes.integrations, label: 'Integrations', icon: 'plug' },
  { value: settingsRoutes.rules, label: 'Capture rules', icon: 'captureRules' },
  { value: workflowRoutes.settings, label: 'Automation', icon: 'zap' },
] satisfies { value: string; label: string; icon: IconName }[];

function NavItem({ href, icon, logo, children, count, hot, trailing, end = true, active, keys }: {
  href: string; icon?: IconName; logo?: string; children: string; count?: number | string; hot?: boolean; trailing?: string[]; end?: boolean;
  /** The G-sequence that goes here, shown on hover. */
  keys?: string;
  /** Overrides React Router's own matching, for an item that owns some paths under it but not others. */
  active?: boolean;
}) {
  // Matched here rather than through NavLink's className function, so a tooltip can wrap the link.
  const matched = Boolean(useMatch({ path: useResolvedPath(href).pathname, end }));
  const link = <NavLink end={end} className={`navItem ${hot ? 'hot' : ''} ${active ?? matched ? 'active' : ''}`}
    aria-current={active === undefined ? undefined : active ? 'page' : 'false'} to={href}>
    {logo ? <Logo name={logo} size={15}/> : icon && <Icon name={icon} size={15}/>}
    <span>{children}</span>{count !== undefined && <span className="navCount">{count}</span>}
    {/* Logos sit where counts do, so labels stay aligned with every other row. */}
    {trailing && <span className="navLogos" aria-hidden>{trailing.map((name) => <Logo key={name} name={name} size={13}/>)}</span>}
  </NavLink>;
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
  const inWorkflows = /^\/workflows(?:\/(?!(?:runs|templates|settings)(?:\/|$))[^/]+.*)?$/.test(pathname);
  const overview = snapshot.unread;
  const total = overview?.total ?? 0;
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
      {!collectorLinked && <Hint label="No agent linked: link Claude Code or Cursor to capture activity" side="right">
        <Link className="collectorDot" to={pageUrl(routes.onboarding)} aria-label="No agent linked. Link Claude Code or Cursor"><StatusDot/></Link>
      </Hint>}
      <IconButton className="mobileOnly" icon="x" label="Close navigation" onClick={onClose}/>
    </div>
    <div className="sidebarActions">
      <Button variant="ghost" className="searchTrigger" aria-keyshortcuts={ariaKeys('mod+k')} onClick={onSearch}>
        <Icon name="search" size={15}/><span>Search</span><Keys keys="mod+k"/>
      </Button>
      <IconButton boxed icon={dark ? 'sun' : 'moon'} label="Dark mode" aria-pressed={dark} onClick={toggleTheme}/>
    </div>
    <nav className="nav" aria-label="Workspace" onClick={closeOnLink}>
      <NavItem href={pageUrl(routes.inbox)} icon="attention" count={count(attention)}
        hot={attention > 0} keys="g>i">Needs attention</NavItem>
      <NavItem href={pageUrl(routes.all)} icon="layers" count={count(total)} keys="g>a">All actions</NavItem>
      <div className="navLabel">Automate</div>
      <NavItem href={pageUrl(routes.workflows)} icon="workflow" end={false} active={inWorkflows} keys="g>w">Workflows</NavItem>
      <NavItem href={pageUrl(workflowRoutes.allRuns)} icon="history" keys="g>r">Runs</NavItem>
      <NavItem href={pageUrl(workflowRoutes.templates)} icon="templates" keys="g>t">Templates</NavItem>
      <div className="navLabel">Setup</div>
      <SettingsMenu active={inSettings}/>
      <NavItem href={pageUrl(routes.onboarding)} icon="link" trailing={['claude', 'cursor']}>Link agents</NavItem>
    </nav>
    <nav className="shrink-0 pt-(--space-2)" aria-label="Help" onClick={closeOnLink}>
      <NavItem href={pageUrl(routes.docs)} icon="book" end={false}>Docs</NavItem>
    </nav>
    <div className="mt-(--space-4) shrink-0 border-t border-line pt-(--space-2)">
      <AccountMenu user={snapshot.user}/>
    </div>
  </aside>;
}
