import { useSyncExternalStore, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { Dialog, Tabs } from 'radix-ui';
import { Button } from '../primitives/button';
import { Icon, type IconName } from '../primitives/icon';

/**
 * A large settings panel over the app, with its own menu on the left (tabs at the top on a phone). Each section has a
 * fixed header and a body that scrolls with the app's thin scrollbar. For settings that belong to the person rather
 * than the workspace.
 */
// At this width the menu becomes a row of tabs, so Left and Right move through it.
const narrow = '(max-width: 740px)';
const watchWidth = (change: () => void) => {
  const media = matchMedia(narrow);
  media.addEventListener('change', change);
  return () => media.removeEventListener('change', change);
};

export function SettingsPanel({ open, onOpenChange, onCloseAutoFocus, title, sections, section, onSection, header, menuFooter, children }: {
  open: boolean; onOpenChange: (open: boolean) => void; title: string;
  onCloseAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onCloseAutoFocus'];
  sections: { value: string; label: string; icon: IconName }[]; section: string; onSection: (section: string) => void;
  /** Above the menu, such as who is signed in. */
  header?: ReactNode;
  /** Below the menu, such as Sign out. */
  menuFooter?: ReactNode;
  /** One PanelPage per section. */
  children: ReactNode;
}) {
  const row = useSyncExternalStore(watchWidth, () => matchMedia(narrow).matches, () => false);
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="uiOverlay"/>
    <Dialog.Content className="settingsPanel" aria-describedby={undefined} onCloseAutoFocus={onCloseAutoFocus}>
      <Dialog.Title className="sr-only">{title}</Dialog.Title>
      <Tabs.Root className="panelBody" orientation={row ? 'horizontal' : 'vertical'} value={section} onValueChange={onSection}>
        <div className="panelNav uiScroll">
          {header && <div className="panelHeader">{header}</div>}
          <Tabs.List className="panelTabs" aria-label={title}>
            {sections.map(({ value, label, icon }) => <Tabs.Trigger key={value} className="panelTab" value={value}>
              <Icon name={icon} size={15}/>{label}
            </Tabs.Trigger>)}
          </Tabs.List>
          {menuFooter && <div className="panelNavFoot">{menuFooter}</div>}
        </div>
        <div className="panelMain">{children}</div>
      </Tabs.Root>
      <Dialog.Close asChild><Button variant="ghost" className="uiIconButton dialogClose" aria-label="Close settings"><Icon name="x"/></Button></Dialog.Close>
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}

/** One section of a SettingsPanel: a fixed header with its title, then its settings, which scroll. */
export function PanelPage({ value, title, description, children }: { value: string; title: string; description?: string; children: ReactNode }) {
  return <Tabs.Content className="panelPage" value={value}>
    <header className="panelPageHead"><h2>{title}</h2>{description && <p>{description}</p>}</header>
    <div className="panelScroll uiScroll"><div className="settingsBlocks">{children}</div></div>
  </Tabs.Content>;
}
