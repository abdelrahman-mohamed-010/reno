import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { AlertDialog, Dialog } from 'radix-ui';
import { Button, Hint } from './button';
import { FormActions } from './fields';
import { Icon } from './icon';

export function Modal({ open, onOpenChange, onOpenAutoFocus, onCloseAutoFocus, title, description, className = '', children }: {
  open: boolean; onOpenChange: (v: boolean) => void; title: string; description: string; className?: string; children: ReactNode;
  onOpenAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onOpenAutoFocus'];
  onCloseAutoFocus?: ComponentPropsWithoutRef<typeof Dialog.Content>['onCloseAutoFocus'];
}) {
  return <Dialog.Root open={open} onOpenChange={onOpenChange}><Dialog.Portal>
    <Dialog.Overlay className="uiOverlay"/>
    <Dialog.Content className={`uiDialog ${className}`} onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus}>
      <Dialog.Title>{title}</Dialog.Title>
      <Dialog.Description>{description}</Dialog.Description>
      <Dialog.Close asChild><Button variant="ghost" className="uiIconButton dialogClose" aria-label="Close dialog"><Icon name="x"/></Button></Dialog.Close>
      {children}
    </Dialog.Content>
  </Dialog.Portal></Dialog.Root>;
}
/** A destructive button that asks first. `open` lets a shortcut ask too; `keys` shows that shortcut on hover. */
export function Confirm({ label, description, onConfirm, keys, open, onOpenChange, children }: {
  label: string; description: string; onConfirm: () => void; keys?: string;
  open?: boolean; onOpenChange?: (open: boolean) => void; children?: ReactNode;
}) {
  const trigger = <AlertDialog.Trigger asChild><Button variant="danger">{children ?? label}</Button></AlertDialog.Trigger>;
  return <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
    {keys ? <Hint label={`${label}, after you confirm`} keys={keys}>{trigger}</Hint> : trigger}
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

