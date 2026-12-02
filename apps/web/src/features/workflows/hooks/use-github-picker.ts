import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useAction } from 'convex/react';
import { useQuery } from '@tanstack/react-query';
import {
  githubReviewerPattern, githubTeamPattern, normalizeGithubReviewer, normalizeGithubTeam,
  type GithubDirectoryEntry,
} from '@reno/core';
import { api } from '@/lib/convex';
import { readableError } from '@/lib/feedback';
import type { FormContext } from '../nodes/types';

export type GithubPickerKind = 'user' | 'team' | 'repo' | 'org';

const repoPattern = /^[\w.-]+\/[\w.-]+$/;
const orgPattern = /^[\w.-]{1,100}$/;

const kindConfig: Record<GithubPickerKind, {
  pattern: RegExp;
  normalize: (raw: string) => string;
  chipLabel: (value: string) => string;
  hint: string;
  canSearchOffline: boolean;
}> = {
  user: {
    pattern: githubReviewerPattern,
    normalize: normalizeGithubReviewer,
    chipLabel: (value) => `@${value}`,
    hint: 'Use GitHub usernames like octocat.',
    canSearchOffline: false,
  },
  team: {
    pattern: githubTeamPattern,
    normalize: normalizeGithubTeam,
    chipLabel: (value) => value,
    hint: 'Use team slugs like security-team.',
    canSearchOffline: false,
  },
  repo: {
    pattern: repoPattern,
    normalize: (raw) => raw.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/^\/+|\/+$/g, ''),
    chipLabel: (value) => value,
    hint: 'Use owner/name for each, like acme/web.',
    canSearchOffline: true,
  },
  org: {
    pattern: orgPattern,
    normalize: (raw) => raw.trim().replace(/^@+/, '').replace(/^https?:\/\/github\.com\//i, '').split('/')[0] ?? '',
    chipLabel: (value) => value,
    hint: 'Use the name in the GitHub address, like acme.',
    canSearchOffline: true,
  },
};

/**
 * State and live search for the GitHub picker (reviewers, teams, repositories, organizations).
 * Keeps Convex / React Query calls and keyboard navigation out of the presentational component.
 */
export function useGithubPicker({
  kind, values, onChange, context, max = 15,
}: {
  kind: GithubPickerKind;
  values: string[];
  onChange: (next: string[]) => void;
  context: FormContext;
  max?: number;
}) {
  const searchAction = useAction(api.integrations.githubDirectory.search);
  const connected = context.connected.has('github');
  const config = kindConfig[kind];
  const canQuery = connected || config.canSearchOffline;

  const [draft, setDraft] = useState('');
  const [debounced, setDebounced] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [invalid, setInvalid] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const cleanDraft = draft.trim().replace(/^@+/, '');

  useEffect(() => {
    if (!cleanDraft) {
      setDebounced('');
      return;
    }
    const timer = window.setTimeout(() => setDebounced(cleanDraft), 220);
    return () => window.clearTimeout(timer);
  }, [cleanDraft]);

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, []);

  const query = useQuery<GithubDirectoryEntry[]>({
    queryKey: ['github-directory', context.workspaceId ?? 'personal', kind, debounced, connected],
    queryFn: () => searchAction({ workspaceId: context.workspaceId, kind, query: debounced }),
    enabled: canQuery && open,
    staleTime: 60_000,
    placeholderData: (previous) => previous,
  });

  const chosenLower = useMemo(() => new Set(values.map((v) => v.toLowerCase())), [values]);
  const suggestions = useMemo(
    () => (query.data ?? []).filter((entry) => !chosenLower.has(entry.value.toLowerCase())),
    [query.data, chosenLower],
  );

  const normalizedDraft = cleanDraft ? config.normalize(draft) : '';
  const canAddManual = Boolean(
    normalizedDraft
    && config.pattern.test(normalizedDraft)
    && !chosenLower.has(normalizedDraft.toLowerCase())
    && !suggestions.some((entry) => entry.value.toLowerCase() === normalizedDraft.toLowerCase())
    && values.length < max,
  );

  const addMany = (raw: string) => {
    const tokens = raw.split(/[,\s]+/).map((item) => config.normalize(item)).filter(Boolean);
    if (!tokens.length) return;
    const next = [...values];
    const seen = new Set(values.map((v) => v.toLowerCase()));
    const bad: string[] = [];
    for (const token of tokens) {
      if (!config.pattern.test(token)) {
        bad.push(token);
        continue;
      }
      const lower = token.toLowerCase();
      if (!seen.has(lower) && next.length < max) {
        seen.add(lower);
        next.push(token);
      }
    }
    if (next.length !== values.length) onChange(next);
    setInvalid(bad.join(', '));
    setDraft(bad.join(', '));
    setActiveIndex(0);
  };

  const pick = (value: string) => {
    const normalized = config.normalize(value);
    if (!config.pattern.test(normalized) || chosenLower.has(normalized.toLowerCase()) || values.length >= max) return;
    onChange([...values, normalized]);
    setDraft('');
    setInvalid('');
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const remove = (target: string) => {
    onChange(values.filter((value) => value !== target));
  };

  const totalItems = suggestions.length + (canAddManual ? 1 : 0);
  const active = totalItems > 0 ? Math.min(activeIndex, totalItems - 1) : -1;

  const onInputChange = (next: string) => {
    setInvalid('');
    if (/[,\n]/.test(next)) {
      addMany(next);
      return;
    }
    setDraft(next);
    setActiveIndex(0);
    if (!open) setOpen(true);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      if (!open) setOpen(true);
      if (totalItems > 0) {
        event.preventDefault();
        setActiveIndex((prev) => (prev + 1) % totalItems);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      if (totalItems > 0) {
        event.preventDefault();
        setActiveIndex((prev) => (prev - 1 + totalItems) % totalItems);
      }
      return;
    }
    if (event.key === 'Escape') {
      setOpen(false);
      return;
    }
    if (event.key === 'Backspace' && !draft && values.length) {
      event.preventDefault();
      remove(values[values.length - 1]);
      return;
    }
    if (event.key === 'Enter' || event.key === ',' || (event.key === 'Tab' && open && totalItems > 0 && draft.trim())) {
      if (open && active >= 0 && active < suggestions.length && event.key !== ',') {
        event.preventDefault();
        pick(suggestions[active].value);
        return;
      }
      if (draft.trim()) {
        event.preventDefault();
        addMany(draft);
      }
    }
  };

  const onBlur = () => {
    if (draft.trim() && !open) addMany(draft);
  };

  return {
    connected,
    canQuery,
    containerRef,
    inputRef,
    draft,
    cleanDraft,
    normalizedDraft,
    open,
    setOpen,
    active,
    setActiveIndex,
    invalid,
    hint: config.hint,
    chipLabel: config.chipLabel,
    suggestions,
    canAddManual,
    loading: query.isPending,
    error: query.error ? readableError(query.error) : undefined,
    showMenu: open && (canQuery || canAddManual || Boolean(draft.trim())),
    pick,
    remove,
    onInputChange,
    onKeyDown,
    onBlur,
  };
}
