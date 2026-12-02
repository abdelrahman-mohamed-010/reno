import { useState, type FormEvent } from 'react';
import { useMutation } from 'convex/react';
import { maxRedactionRules, redact, validateRedactionRule, type RedactionMode, type RedactionRule } from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { WorkspacePageProps } from '@/lib/workspace';

export function useRedactionRules({ snapshot, workspaceId, toast }: WorkspacePageProps) {
  const save = useMutation(api.workspaces.settings.update);
  const rules: RedactionRule[] = snapshot.settings.redactions ?? [];
  const [pattern, setPattern] = useState('');
  const [mode, setMode] = useState<RedactionMode>('prefix');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [sample, setSample] = useState('');

  const add = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const candidate: RedactionRule = {
      pattern: pattern.trim(),
      mode,
      ...(label.trim() ? { label: label.trim() } : {}),
    };
    const problem = validateRedactionRule(candidate);
    if (problem) {
      setError(problem);
      return;
    }
    if (rules.length >= maxRedactionRules) {
      setError(`A workspace can have up to ${maxRedactionRules}. Remove one first.`);
      return;
    }
    const next = [
      ...rules.filter((rule) => !(rule.pattern === candidate.pattern && rule.mode === candidate.mode)),
      candidate,
    ];
    setSaving(true);
    setError(null);
    try {
      await save({ workspaceId, value: { redactions: next } });
      setPattern('');
      setLabel('');
      toast('Added. Reno hides it in new activity from now on.');
    } catch (err) {
      setError(readableError(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (target: RedactionRule) => {
    const next = rules.filter((rule) => !(rule.pattern === target.pattern && rule.mode === target.mode));
    setSaving(true);
    try {
      await save({ workspaceId, value: { redactions: next } });
      toast(`Removed ${target.label ?? target.pattern}. Activity already saved stays hidden.`);
    } catch (err) {
      toast(readableError(err));
    } finally {
      setSaving(false);
    }
  };

  // The preview uses the built-in formats, the saved ones, and the one being typed when it is valid.
  const previewRules = pattern.trim() && !validateRedactionRule({ pattern: pattern.trim(), mode })
    ? [...rules, { pattern: pattern.trim(), mode }]
    : rules;
  const previewOutput = sample ? redact(sample, previewRules) : '';
  const previewMatched = Boolean(sample && previewOutput !== sample);

  return {
    rules,
    pattern,
    setPattern: (next: string) => { setPattern(next); setError(null); },
    mode,
    setMode: (next: string) => { setMode(next as RedactionMode); setError(null); },
    label,
    setLabel,
    error,
    saving,
    add,
    remove,
    sample,
    setSample,
    previewOutput,
    previewMatched,
    atLimit: rules.length >= maxRedactionRules,
  };
}
