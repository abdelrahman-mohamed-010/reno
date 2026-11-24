import { useEffect, useState, type FormEvent } from 'react';
import { useAuthActions } from '@convex-dev/auth/react';
import { useMutation } from 'convex/react';
import { create } from 'zustand';
import type { Preferences } from '@reno/core';
import { useBrowserAlerts } from '@/hooks/use-browser-alerts';
import { usePreferences } from '@/hooks/use-preferences';
import { useCommandOverlay } from '@/lib/commands';
import { api } from '@/lib/convex';
import { focusOpener } from '@/lib/focus';
import { readableError } from '@/lib/feedback';
import { dateExample, timeExample } from '@/lib/format';
import { useWorkspace } from '@/lib/workspace';
import { useThemeChoice } from './use-appearance';

export type AccountSection = 'profile' | 'preferences' | 'notifications' | 'shortcuts';

/** Which section of the account panel is open, if any. Anything can open it, such as the account menu or Ctrl+K. */
export const useAccountPanel = create<{ section?: AccountSection; returnFocus?: (event: Event) => void; show: (section?: AccountSection) => void }>((set, get) => ({
  show: (section) => set({ section, returnFocus: section && !get().section ? focusOpener() : get().returnFocus }),
}));

const weekday = (day: number) => new Intl.DateTimeFormat(undefined, { weekday: 'long' }).format(new Date(2026, 10, 22 + day));

/** Everything that belongs to the person rather than the workspace: their name, preferences, theme, notifications, shortcuts. */
export function useAccountSettings() {
  const { snapshot, toast } = useWorkspace();
  const { section, show, returnFocus } = useAccountPanel();
  const { preferences, update } = usePreferences();
  const { choice, choose } = useThemeChoice();
  const alerts = useBrowserAlerts();
  const { signOut } = useAuthActions();
  const rename = useMutation(api.account.profile.rename);
  const removeData = useMutation(api.account.data.deleteData);
  const showOverlay = useCommandOverlay((state) => state.show);
  const email = snapshot.user?.login ?? '';
  const savedName = snapshot.user?.name && snapshot.user.name !== 'Reno' ? snapshot.user.name : '';
  // What's typed in the name field, until it's saved, and how saving went. Shown in the panel: a modal hides toasts from screen readers.
  const [draft, setDraft] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ saved?: boolean; error?: string }>({});
  const name = draft ?? savedName;
  // The panel stays mounted: closed, it forgets what was typed.
  useEffect(() => { if (!section) { setDraft(undefined); setResult({}); } }, [section]);
  const now = Date.now();

  return {
    open: Boolean(section), returnFocus, section: section ?? 'profile', setSection: (next: string) => show(next as AccountSection), close: () => show(undefined),
    who: { name: savedName || email.split('@')[0] || 'Your account', email },
    profile: {
      name, saving, changed: Boolean(name.trim()) && name.trim() !== savedName, ...result,
      setName(next: string) { setDraft(next); setResult({}); },
      async save(event: FormEvent) {
        event.preventDefault();
        setSaving(true);
        try { await rename({ name }); setDraft(undefined); setResult({ saved: true }); }
        catch (error) { setResult({ error: readableError(error) }); }
        finally { setSaving(false); }
      },
    },
    deleteData: () => void removeData({}).then(() => toast('Account data deleted'), (error: unknown) => toast(readableError(error))),
    signOut: () => void signOut(),
    preferences, theme: choice, chooseTheme: choose, alerts,
    set: <K extends keyof Preferences>(key: K) => (value: Preferences[K]) => update({ [key]: value }),
    showShortcuts: () => { show(undefined); showOverlay('shortcuts'); },
    options: {
      timeFormat: [
        { value: '24h', label: `24-hour · ${timeExample('24h', now)}` },
        { value: '12h', label: `12-hour · ${timeExample('12h', now)}` },
        { value: 'system', label: `Match this browser · ${timeExample('system', now)}` },
      ],
      dateFormat: [
        { value: 'month', label: dateExample('month', now) },
        { value: 'day', label: dateExample('day', now) },
        { value: 'iso', label: dateExample('iso', now) },
        { value: 'system', label: `Match this browser · ${dateExample('system', now)}` },
      ],
      weekStart: [{ value: 'monday', label: weekday(1) }, { value: 'sunday', label: weekday(0) }, { value: 'system', label: 'Match this browser' }],
      startPage: [{ value: 'attention', label: 'Needs attention' }, { value: 'all', label: 'All actions' }],
      afterReview: [{ value: 'next', label: 'Open the next item to review' }, { value: 'stay', label: 'Stay on the item' }],
      groupBy: [{ value: 'day', label: 'Day' }, { value: 'session', label: 'Session' }, { value: 'repo', label: 'Repository' }],
      density: [{ value: 'comfortable', label: 'Comfortable · two lines' }, { value: 'compact', label: 'Compact · one line' }],
    } satisfies { [K in keyof Preferences]?: { value: Preferences[K]; label: string }[] },
  };
}
