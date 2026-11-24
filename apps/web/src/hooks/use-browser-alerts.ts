import { useState } from 'react';
import { create } from 'zustand';

const storageKey = 'reno.browserAlerts';
const supported = typeof window !== 'undefined' && 'Notification' in window;

function stored() {
  try { return localStorage.getItem(storageKey) === 'on'; } catch { return false; }
}

/** Whether this browser shows a notification for new Needs attention items. Off until the person turns it on. */
export const useAlertsSwitch = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: stored(),
  set: (on) => {
    try { localStorage.setItem(storageKey, on ? 'on' : 'off'); } catch { /* Private windows can refuse storage; the switch still holds for now. */ }
    set({ on });
  },
}));

export const alertsReady = () => supported && Notification.permission === 'granted' && useAlertsSwitch.getState().on;

/** Account settings → Notifications: turn browser notifications on (asking the browser first) or off, and send a test. */
export function useBrowserAlerts() {
  const { on, set } = useAlertsSwitch();
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(supported ? Notification.permission : 'unsupported');
  return {
    supported, permission, on: on && permission === 'granted',
    async toggle(next: boolean) {
      if (!next || !supported) { set(false); return; }
      const answer = Notification.permission === 'default' ? await Notification.requestPermission() : Notification.permission;
      setPermission(answer);
      set(answer === 'granted');
    },
    test() {
      if (supported && Notification.permission === 'granted') {
        new Notification('Reno notifications are on', { body: 'New actions that need attention show up like this while Reno is open.', icon: '/icon-192.png', tag: 'reno-test' });
      }
    },
  };
}
