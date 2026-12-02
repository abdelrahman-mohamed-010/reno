import { Button, Callout, ConfirmDialog, Hint, Icon, Menu, MenuContent, MenuItem, MenuPortal, MenuSeparator, MenuTrigger } from '@reno/ui';
import type { useListDelete } from '../hooks/use-list-delete';

type Cleanup = ReturnType<typeof useListDelete>;

/**
 * The list's ⋯ menu, beside its title: mark everything reviewed, and delete what the list shows, for good. Deleting is
 * always confirmed with the count; only the confirm's last button is red.
 */
export function ListMenu({ cleanup, review }: { cleanup: Cleanup; review: { label: string; enabled: boolean; run: () => void } }) {
  return <>
    <Menu modal={false}>
      <Hint label="List options">
        <MenuTrigger asChild>
          <Button size="sm" variant="ghost" className="uiIconButton listMenu" aria-label="List options"><Icon name="moreHorizontal" size={15}/></Button>
        </MenuTrigger>
      </Hint>
      <MenuPortal>
        <MenuContent align="start" side="bottom" sideOffset={4} className="uiSelectContent min-w-52">
          <MenuItem className="uiSelectItem" disabled={!review.enabled} onSelect={review.run}><Icon name="checks" size={14}/>{review.label}</MenuItem>
          <MenuSeparator className="my-1 border-t border-line"/>
          {cleanup.reviewedPossible && <MenuItem className="uiSelectItem" disabled={cleanup.empty} onSelect={() => cleanup.ask('reviewed')}>
            <Icon name="trash" size={14}/>Delete reviewed…
          </MenuItem>}
          <MenuItem className="uiSelectItem" disabled={cleanup.empty} onSelect={() => cleanup.ask('all')}><Icon name="trash" size={14}/>Delete all…</MenuItem>
        </MenuContent>
      </MenuPortal>
    </Menu>
    <ConfirmDialog open={cleanup.open} onOpenChange={cleanup.setOpen} title={cleanup.title} description={cleanup.description}
      confirm={cleanup.confirm} danger busy={cleanup.busy} onConfirm={cleanup.confirmDelete}>
      {cleanup.error && <Callout tone="bad" size="sm" role="alert">{cleanup.error}</Callout>}
    </ConfirmDialog>
  </>;
}
