import { useState } from 'react';
import { create } from 'zustand';
import { playAlertSound, soundSupported } from '@/lib/alert-sound';

const storageKey = 'reno.browserAlerts';
const soundStorageKey = 'reno.alertSound';
const supported = typeof window !== 'undefined' && 'Notification' in window;

function stored(key: string) {
  try { return localStorage.getItem(key) === 'on'; } catch { return false; }
}

/** Whether this browser shows a notification for new Needs attention items. Off until the person turns it on. */
export const useAlertsSwitch = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: stored(storageKey),
  set: (on) => {
    try { localStorage.setItem(storageKey, on ? 'on' : 'off'); } catch { /* Private windows can refuse storage; the switch still holds for now. */ }
    set({ on });
  },
}));

/** Whether this browser plays a subtle chime for new Needs attention items. Off until the person turns it on. */
export const useAlertSoundSwitch = create<{ on: boolean; set: (on: boolean) => void }>((set) => ({
  on: stored(soundStorageKey),
  set: (on) => {
    try { localStorage.setItem(soundStorageKey, on ? 'on' : 'off'); } catch { /* Private windows can refuse storage; the switch still holds for now. */ }
    set({ on });
  },
}));

export const alertsReady = () => supported && Notification.permission === 'granted' && useAlertsSwitch.getState().on;
export const alertSoundReady = () => soundSupported() && useAlertSoundSwitch.getState().on;

/** Account settings → Notifications: turn browser notifications and alert sound on or off, and test either one. */
export function useBrowserAlerts() {
  const { on, set } = useAlertsSwitch();
  const sound = useAlertSoundSwitch();
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(supported ? Notification.permission : 'unsupported');
  const audioSupported = soundSupported();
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
    sound: {
      supported: audioSupported,
      on: audioSupported && sound.on,
      toggle(next: boolean) {
        if (!next || !audioSupported) { sound.set(false); return; }
        sound.set(true);
        // Play once on user gesture so the browser unlocks AudioContext immediately and previews the chime.
        void playAlertSound();
      },
      test() {
        return playAlertSound();
      },
    },
  };
}
