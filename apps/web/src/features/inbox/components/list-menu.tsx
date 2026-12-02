import { Button, Callout, ConfirmDialog, Hint, Icon, Logo, Menu, MenuContent, MenuItem, MenuPortal, MenuSeparator, MenuTrigger } from '@reno/ui';
import type { useListDelete } from '../hooks/use-list-delete';

type Cleanup = ReturnType<typeof useListDelete>;

/**
 * The list's ⋯ menu, beside its title: mark everything reviewed, export the view as CSV/JSON, and delete what the list
 * shows, for good. Deleting is always confirmed with the count; only the confirm's last button is red.
 */
export function ListMenu({ cleanup, review, onExport }: {
  cleanup: Cleanup;
  review: { label: string; enabled: boolean; run: () => void };
  onExport?: { enabled: boolean; busy?: boolean; pendingFormat?: 'csv' | 'json'; csv: () => void; json: () => void };
}) {
  const exportDisabled = !onExport?.enabled || Boolean(onExport?.busy);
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
          {onExport && <>
            <MenuSeparator className="my-1 border-t border-line"/>
            <MenuItem className="uiSelectItem" disabled={exportDisabled} onSelect={onExport.csv}>
              <Logo name="csv" size={14}/>{onExport.pendingFormat === 'csv' ? 'Exporting CSV…' : 'Export CSV'}
            </MenuItem>
            <MenuItem className="uiSelectItem" disabled={exportDisabled} onSelect={onExport.json}>
              <Logo name="json" size={14}/>{onExport.pendingFormat === 'json' ? 'Exporting JSON…' : 'Export JSON'}
            </MenuItem>
          </>}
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
