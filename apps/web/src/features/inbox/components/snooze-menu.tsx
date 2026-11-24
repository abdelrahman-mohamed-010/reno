import { Button, Hint, Icon, Keys, Menu, MenuContent, MenuItem, MenuLabel, MenuPortal, MenuSeparator, MenuTrigger } from '@reno/ui';
import type { useSnooze } from '../hooks/use-snooze';

/** The top bar's snooze icon: when the item should come back to Needs attention (H opens it). */
export function SnoozeMenu({ snooze }: { snooze: ReturnType<typeof useSnooze> }) {
  return <Menu modal={false} open={snooze.open} onOpenChange={snooze.setOpen}>
    <Hint label={snooze.snoozed ? 'Snoozed: change or wake it' : 'Snooze'} keys="h">
      <MenuTrigger asChild>
        <Button variant="ghost" className="uiIconButton" aria-label={snooze.snoozed ? 'Snoozed: change or wake it' : 'Snooze'} data-active={snooze.snoozed ? '' : undefined}>
          <Icon name="snooze"/>
        </Button>
      </MenuTrigger>
    </Hint>
    <MenuPortal>
      <MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-60">
        <MenuLabel className="px-2 py-1.5 text-sm text-ink-3">Back in Needs attention</MenuLabel>
        {snooze.options.map((option) => <MenuItem key={option.id} className="uiSelectItem" disabled={option.disabled} onSelect={() => void snooze.choose(option)}>
          <span className="grow">{option.label}</span><span className="text-ink-3">{option.detail}</span>
        </MenuItem>)}
        {snooze.snoozed && <>
          <MenuSeparator className="my-1 border-t border-line"/>
          <MenuItem className="uiSelectItem" onSelect={snooze.wake}><Icon name="bell" size={14}/>Wake it now<Keys keys="shift+h" className="menuKeys"/></MenuItem>
        </>}
      </MenuContent>
    </MenuPortal>
  </Menu>;
}
