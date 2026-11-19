import { useState, type FormEvent } from 'react';
import { useMutation } from 'convex/react';
import type { Settings } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

export function useCaptureRules({ snapshot, workspaceId, toast }: WorkspacePageProps) {
  const updateRule = useMutation(api.workspaces.settings.updateCaptureRule);
  const updateSettings = useMutation(api.workspaces.settings.update);
  const [mode, setMode] = useState('show');
  const { settings } = snapshot;
  const saveOverrides = (overrides: Settings['overrides']) => void updateSettings({ value: { overrides }, workspaceId })
    .then(() => toast('Tool overrides saved'), (error) => toast(readableError(error)));
  function addOverride(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const pattern = String(new FormData(form).get('pattern') ?? '').trim();
    if (!pattern) return;
    saveOverrides([...settings.overrides.filter((item) => item.pattern !== pattern), { pattern, mode: mode === 'hide' ? 'hide' : 'show' }]);
    form.reset();
  }
  return { settings, mode, setMode, addOverride,
    removeOverride: (pattern: string) => saveOverrides(settings.overrides.filter((item) => item.pattern !== pattern)),
    changeRule: (rule: string, mode: string) => {
      if (mode === 'skip' || mode === 'record' || mode === 'attention') {
        void updateRule({ workspaceId, rule, mode }).catch((error) => toast(readableError(error)));
      }
    },
  };
}
