/** True inside a dialog or an open menu, where keys belong to that overlay. */
export const insideOverlay = (event: KeyboardEvent) => event.target instanceof Element &&
  Boolean(event.target.closest('[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]'));

export function isOverlayTarget(event: KeyboardEvent) {
  return event.defaultPrevented || insideOverlay(event);
}

export function isTextEntry(event: KeyboardEvent) {
  return event.target instanceof Element && Boolean(event.target.closest('input, textarea, select, [contenteditable]'));
}
