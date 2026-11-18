import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { AlertDialog, Dialog } from 'radix-ui';
import { Button } from './button';
import { FormActions } from './fields';
import { Icon } from './icon';

export function Modal({ open, onOpenChange, onOpenAutoFocus, onCloseAutoFocus, title, description, children }: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; description: string; children: ReactNode;
  onOpenAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onOpenAutoFocus'];
  onCloseAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onCloseAutoFocus'];
}) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="uiOverlay"/>
    <Dialog.Content className="uiDialog" onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus}>
      <Dialog.Title>{title}</Dialog.Title>
      <Dialog.Description>{description}</Dialog.Description>
      <Dialog.Close asChild><Button variant="ghost" className="uiIconButton dialogClose" aria-label="Close dialog"><Icon name="x"/></Button></Dialog.Close>
      {children}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
export function Confirm({ label, description, onConfirm, children }: { label: string; description: string; onConfirm: () => void; children?: ReactNode }) {
  return <AlertDialog.Root>
    <AlertDialog.Trigger asChild><Button variant="danger">{children ?? label}</Button></AlertDialog.Trigger>
    <AlertDialog.Portal><AlertDialog.Overlay className="uiOverlay"/>
      <AlertDialog.Content className="uiDialog">
        <AlertDialog.Title>{label}</AlertDialog.Title>
        <AlertDialog.Description>{description}</AlertDialog.Description>
        <FormActions><AlertDialog.Cancel asChild><Button>Cancel</Button></AlertDialog.Cancel>
          <AlertDialog.Action asChild><Button variant="danger" onClick={onConfirm}>{label}</Button></AlertDialog.Action></FormActions>
      </AlertDialog.Content>
    </AlertDialog.Portal>
  </AlertDialog.Root>;
}

