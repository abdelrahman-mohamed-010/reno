import type { ReactNode } from 'react';
import {
  Avatar, Button, CheckboxOption, DateRangeCalendar, FilterChoices, FilterMenu, FormActions, Hint, Icon, Input, Logo, Modal, type FilterSection, type IconName,
} from '@reno/ui';
import { glyph, sessionLabel, type Action, type Session } from '@reno/core';
import type { Id } from '@/lib/convex';
import { dateOf, timeOf, weekStartsOn } from '@/lib/format';
import { PaginationTail } from '@/components/pagination-tail';
import { advancedFilterKeys, advancedFilters, appName, apps as allApps, dateLabel, sessionPageSize,
  type AdvancedFilterKey, type AdvancedFilterValues, type DateFilterValue } from '../lib/filters';
import { useDateField } from '../hooks/use-date-field';
import { useFirstSelectedSession, useSessionOptions } from '../hooks/use-session-options';

const toggle = <T extends string>(current: T[], value: T) => current.includes(value) ? current.filter((item) => item !== value) : [...current, value];

/** What the list is filtered by, and how to change it: from the inbox's useInbox. `attention`: the list is Needs attention. */
export type FeedFilterState = {
  attention: boolean;
  apps: Action['app'][]; sessions: string[]; search: string; advanced: AdvancedFilterValues; date?: DateFilterValue; workspaceId?: Id<'workspaces'>;
  changeFilters: (name?: 'q' | 'app' | 'session' | AdvancedFilterKey, values?: string[]) => void;
  changeDate: (value?: DateFilterValue) => void;
  clearAdvancedFilters: () => void;
};

const advancedIcons: Record<AdvancedFilterKey, IconName> = {
  review: 'checks', result: 'good', agent: 'zap', claims: 'quote', note: 'note', snooze: 'snooze',
};

function AppOptions({ selected, onChange }: { selected: Action['app'][]; onChange: (apps: Action['app'][]) => void }) {
  return <div className="p-1">{allApps.map((app) => <CheckboxOption key={app} checked={selected.includes(app)} label={appName(app)}
    icon={<Logo name={app} size={14}/>} onChange={() => onChange(toggle(selected, app))}/>)}</div>;
}

function sessionDetails(session: Session) {
  const source = session.repo ?? session.folder;
  return [source !== sessionLabel(session) ? source : undefined, session.machineLabel, `${dateOf(session.startedAt)} ${timeOf(session.startedAt)}`].filter(Boolean).join(' · ');
}

function SessionOptions({ selected, onChange, workspaceId }: {
  selected: string[]; onChange: (sessions: string[]) => void; workspaceId?: Id<'workspaces'>;
}) {
  const { search, setSearch, term, results, status, loadMore } = useSessionOptions(workspaceId);
  return <>
    <div className="p-2"><Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search sessions" aria-label="Search sessions" maxLength={240}/></div>
    <div className="max-h-68 overflow-y-auto overscroll-contain p-1 [scrollbar-width:none]">
      {results.map((session) => <CheckboxOption key={session.id} checked={selected.includes(session.id)} label={sessionLabel(session)} detail={sessionDetails(session)}
        icon={<Avatar name={sessionLabel(session)} appearance="session" fallback={glyph(session)} decorative/>} onChange={() => onChange(toggle(selected, session.id))}/>)}
      {status === 'Exhausted' && results.length === 0 && <p className="p-2 text-ink-3">{term ? 'No matching sessions' : 'No sessions yet'}</p>}
      <PaginationTail status={status} loadMore={loadMore} size={sessionPageSize} compact/>
    </div>
  </>;
}

/** A first choice and how many more: "GitHub +1". */
function Summary({ icon, label, count }: { icon?: ReactNode; label?: string; count: number }) {
  return <>{icon}<span className="truncate">{label ?? `${count} selected`}</span>{label && count > 1 && <span className="tabular-nums">+{count - 1}</span>}</>;
}

/**
 * Every filter behind the filter icon in the list's header, each on its own row with what it's set to: App and Session
 * (several at once), Date, and the rest (one choice each). Review status isn't offered on Needs attention, where
 * everything is still to review. A custom date range opens a dialog with the calendar.
 */
export function FeedFilterMenu({ attention, apps, sessions, advanced, date, workspaceId, changeFilters, changeDate }: FeedFilterState) {
  const session = useFirstSelectedSession(sessions, workspaceId);
  const dates = useDateField(date, changeDate);
  const single = (key: AdvancedFilterKey): FilterSection => {
    const { label, options } = advancedFilters[key];
    return {
      key, label, icon: advancedIcons[key], count: advanced[key] ? 1 : 0,
      summary: options.find(({ value }) => value === advanced[key])?.label,
      content: ({ back }) => <FilterChoices options={options} value={advanced[key]} onPick={(value) => { changeFilters(key, value ? [value] : []); back(); }}/>,
    };
  };
  return <>
    <FilterMenu onClearAll={() => changeFilters()} sections={[
      { key: 'app', label: 'App', icon: 'plug', count: apps.length, onClear: () => changeFilters('app'),
        summary: apps[0] && <Summary icon={<Logo name={apps[0]} size={13}/>} label={appName(apps[0])} count={apps.length}/>,
        content: () => <AppOptions selected={apps} onChange={(next) => changeFilters('app', next)}/> },
      { key: 'session', label: 'Session', icon: 'session', count: sessions.length, onClear: () => changeFilters('session'),
        summary: <Summary label={session && sessionLabel(session)} count={sessions.length}/>,
        content: () => <SessionOptions selected={sessions} onChange={(next) => changeFilters('session', next)} workspaceId={workspaceId}/> },
      { key: 'date', label: 'Date', icon: 'calendar', count: date ? 1 : 0, summary: date && dateLabel(date),
        content: ({ back, close }) => <FilterChoices options={dates.options} value={dates.choice} onPick={(value) => {
          dates.pick(value);
          if (value === 'custom') close(); else back();
        }}/> },
      ...advancedFilterKeys.filter((key) => !(attention && key === 'review')).map(single),
    ]}/>
    <Modal open={dates.dialog.open} onOpenChange={(open) => { if (!open) dates.dialog.cancel(); }} title="Custom range"
      description="Pick the first and last day. For a single day, pick it once and apply." className="dateDialog">
      <div className="dateDialogCalendar">
        <DateRangeCalendar label="Choose dates" selected={dates.dialog.draft} onSelect={dates.dialog.setDraft} weekStartsOn={weekStartsOn()}/>
      </div>
      <FormActions>
        <Button onClick={dates.dialog.cancel}>Cancel</Button>
        <Button variant="primary" disabled={!dates.dialog.draft?.from} onClick={dates.dialog.apply}>Apply</Button>
      </FormActions>
    </Modal>
  </>;
}

/** One filter that's on, in the row under the header: what it is, and a click removes it. */
function FilterChip({ label, remove, children }: { label: string; remove: () => void; children: ReactNode }) {
  return <Hint label={`Remove ${label}`}>
    <Button size="sm" variant="ghost" aria-label={`Remove ${label}`} className="filterChip" onClick={remove}>
      {children}<Icon name="x" size={12}/>
    </Button>
  </Hint>;
}

/** The filters that are on, each removable: shown under the header only while there are any. */
export function FeedFilterChips({ apps, sessions, search, advanced, date, workspaceId, changeFilters, changeDate }: FeedFilterState) {
  const session = useFirstSelectedSession(sessions, workspaceId);
  return <>
    {search && <FilterChip label={`the search for ${search}`} remove={() => changeFilters('q')}>
      <Icon name="search" size={13}/><span>{search}</span>
    </FilterChip>}
    {apps.length > 0 && <FilterChip label="the app filter" remove={() => changeFilters('app')}>
      <Summary icon={<Logo name={apps[0]} size={13}/>} label={appName(apps[0])} count={apps.length}/>
    </FilterChip>}
    {sessions.length > 0 && <FilterChip label="the session filter" remove={() => changeFilters('session')}>
      {session && <Avatar name={sessionLabel(session)} appearance="session" fallback={glyph(session)} decorative/>}
      <Summary label={session && sessionLabel(session)} count={sessions.length}/>
    </FilterChip>}
    {date && <FilterChip label="the date filter" remove={() => changeDate()}><span>{dateLabel(date)}</span></FilterChip>}
    {advancedFilterKeys.filter((key) => advanced[key]).map((key) => {
      const label = advancedFilters[key].options.find(({ value }) => value === advanced[key])?.label;
      return <FilterChip key={key} label={`the ${advancedFilters[key].label} filter`} remove={() => changeFilters(key)}><span>{label}</span></FilterChip>;
    })}
  </>;
}
