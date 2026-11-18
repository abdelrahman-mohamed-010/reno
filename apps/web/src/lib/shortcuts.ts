export function isOverlayTarget(event: KeyboardEvent) {
  return event.defaultPrevented || event.target instanceof Element &&
    Boolean(event.target.closest('[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]'));
}

export function isTextEntry(event: KeyboardEvent) {
  return event.target instanceof Element && Boolean(event.target.closest('input, textarea, select, [contenteditable]'));
}
