/**
 * Call as an overlay opens; give the result to its `onCloseAutoFocus`. It gives focus back to the control that had it,
 * or, for a menu item (which goes away with its menu), to the menu's own button. Otherwise the overlay does as usual.
 */
export function focusOpener() {
  const active = document.activeElement;
  const menu = active?.closest('[role="menu"]');
  const target = menu ? document.getElementById(menu.getAttribute('aria-labelledby') ?? '') : active;
  const opener = target instanceof HTMLElement && target !== document.body ? target : undefined;
  return (event: Event) => {
    if (!opener?.isConnected) return;
    event.preventDefault();
    opener.focus();
  };
}
