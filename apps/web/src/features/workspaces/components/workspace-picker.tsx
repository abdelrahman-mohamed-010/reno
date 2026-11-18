import {
  Avatar, Button, Field, Form, FormActions, Icon, Input, Menu, MenuContent, MenuItem, MenuItemIndicator, MenuPortal, MenuRadioGroup,
  MenuRadioItem, MenuSeparator, MenuTrigger, Modal,
} from '@reno/ui';
import type { WorkspaceOption } from '@reno/core';
import type { Id } from '@/lib/convex';
import { useWorkspacePicker } from '../hooks/use-workspace-picker';

type ReportError = (error: unknown) => void;

export function WorkspacePicker({ workspaces, active, onSelect, onCreate, onError }: {
  workspaces: WorkspaceOption[]; active: WorkspaceOption; onSelect: (id: string) => void;
  onCreate: (id: Id<'workspaces'>) => void; onError: ReportError;
}) {
  const { open, setOpen, pending, trigger, nameInput, submit } = useWorkspacePicker(onCreate, onError);
  return <>
    <Menu modal={false}>
      <MenuTrigger asChild>
        <Button ref={trigger} variant="ghost" aria-label={`Switch workspace, ${active.name}`}
          className="min-h-[34px] min-w-0 flex-1 justify-start gap-(--space-4) pl-1 pr-(--space-3) text-left data-[state=open]:bg-hover">
          <Avatar name={active.name} src={active.logo} size="sm" decorative/><span className="grow truncate text-[13.5px] font-semibold text-ink">{active.name}</span>
          <span className="shrink-0 text-ink-3"><Icon name="switcher" size={15}/></span>
        </Button>
      </MenuTrigger>
      <MenuPortal>
        <MenuContent align="start" sideOffset={4} collisionPadding={8}
          onCloseAutoFocus={(event) => { if (open) event.preventDefault(); }}
          className="z-50 w-(--radix-dropdown-menu-trigger-width) min-w-44 max-w-(--radix-dropdown-menu-content-available-width) max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto rounded-(--radius-frame) border border-line bg-panel p-1 text-ink shadow-(--shadow)">
          <MenuRadioGroup value={active.id} onValueChange={onSelect} aria-label="Workspaces">
            {workspaces.map(({ id, name, logo }) => <MenuRadioItem key={id} value={id} textValue={name} className="uiSelectItem pr-2">
              <Avatar name={name} src={logo} decorative/><span className="min-w-0 grow truncate">{name}</span>
              <MenuItemIndicator className="selectIndicator shrink-0"><Icon name="check" size={15}/></MenuItemIndicator>
            </MenuRadioItem>)}
          </MenuRadioGroup>
          <MenuSeparator className="my-1 border-t border-line"/>
          <MenuItem className="uiSelectItem" onSelect={() => setOpen(true)}><Icon name="plus" size={16}/>New workspace</MenuItem>
        </MenuContent>
      </MenuPortal>
    </Menu>
    {open && <Modal open onOpenChange={(next) => { if (!pending) setOpen(next); }}
      onOpenAutoFocus={(event) => { event.preventDefault(); nameInput.current?.focus(); }}
      onCloseAutoFocus={(event) => { event.preventDefault(); trigger.current?.focus(); }} title="Create workspace"
      description="Group projects whose activity and integrations belong together.">
      <Form onSubmit={submit}>
        <Field label="Workspace name" required><Input ref={nameInput} name="name" maxLength={48} placeholder="Example workspace"/></Field>
        <FormActions><Button type="submit" variant="primary" disabled={pending}>{pending ? 'Creating…' : 'Create workspace'}</Button></FormActions>
      </Form>
    </Modal>}
  </>;
}
