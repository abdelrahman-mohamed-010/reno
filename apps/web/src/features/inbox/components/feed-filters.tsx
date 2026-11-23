import { Avatar, Button, CheckboxOption, DateRangeCalendar, Field, FilterPopover, Icon, Input, Logo, Select } from '@reno/ui';
import { glyph, sessionLabel, type Action, type Session } from '@reno/core';
import type { Id } from '@/lib/convex';
import { dateOf, timeOf, weekStartsOn } from '@/lib/format';
import { PaginationTail } from '@/components/pagination-tail';
import { advancedFilterKeys, advancedFilters, appName, apps, dateLabel, sessionPageSize,
  type AdvancedFilterKey, type AdvancedFilterValues, type DateFilterValue } from '../lib/filters';
import { useDateField } from '../hooks/use-date-field';
import { useFirstSelectedSession, useSessionOptions } from '../hooks/use-session-options';

const toggle = <T extends string>(current: T[], value: T) => current.includes(value) ? current.filter((item) => item !== value) : [...current, value];

export function AppFilter({ selected, onChange }: { selected: Action['app'][]; onChange: (apps: Action['app'][]) => void }) {
  const first = selected[0];
  return <FilterPopover label="App" count={selected.length} first={first && appName(first)} icon={first && <Logo name={first} size={13}/>}
    onClear={() => onChange([])}>
    <div className="p-1">{apps.map((app) => <CheckboxOption key={app} checked={selected.includes(app)} label={appName(app)}
      icon={<Logo name={app} size={14}/>} onChange={() => onChange(toggle(selected, app))}/>)}</div>
  </FilterPopover>;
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

export function SessionFilter({ selected, onChange, workspaceId }: {
  selected: string[]; onChange: (sessions: string[]) => void; workspaceId?: Id<'workspaces'>;
}) {
  const first = useFirstSelectedSession(selected, workspaceId);
  return <FilterPopover label="Session" count={selected.length} first={first && sessionLabel(first)}
    icon={first && <Avatar name={sessionLabel(first)} appearance="session" fallback={glyph(first)} decorative/>} onClear={() => onChange([])}>
    <SessionOptions selected={selected} onChange={onChange} workspaceId={workspaceId}/>
  </FilterPopover>;
}

export function AdvancedFilters({ values, date, onChange, onDateChange, onClear }: {
  values: AdvancedFilterValues; date?: DateFilterValue; onChange: (key: AdvancedFilterKey, values?: string[]) => void;
  onDateChange: (value?: DateFilterValue) => void; onClear: () => void;
}) {
  const active = advancedFilterKeys.filter((key) => values[key]);
  return <>
    <FilterPopover label="More" triggerIcon="filters" count={active.length + (date ? 1 : 0)} onClear={onClear}>
      <div className="grid gap-(--space-5) p-(--space-5)">
        <DateField value={date} onChange={onDateChange}/>
        {advancedFilterKeys.map((key) => <Field key={key} label={advancedFilters[key].label}>
          <Select value={values[key] ?? 'all'} options={[{ label: 'Any', value: 'all' }, ...advancedFilters[key].options]}
            onChange={(next) => onChange(key, next === 'all' ? [] : [next])}/>
        </Field>)}
      </div>
    </FilterPopover>
    {date && <Button size="sm" variant="ghost" aria-label="Remove date filter" className="bg-brand-soft text-brand" onClick={() => onDateChange()}>
      {dateLabel(date)}<Icon name="x" size={12}/>
    </Button>}
    {active.map((key) => {
      const label = advancedFilters[key].options.find(({ value }) => value === values[key])?.label;
      return <Button key={key} size="sm" variant="ghost" aria-label={`Remove ${advancedFilters[key].label} filter`}
        className="bg-brand-soft text-brand" onClick={() => onChange(key)}>
        {label}<Icon name="x" size={12}/>
      </Button>;
    })}
  </>;
}

/** Date inside More: a quick range, or Custom range with the calendar right below it. */
export function DateField({ value, onChange }: { value?: DateFilterValue; onChange: (value?: DateFilterValue) => void }) {
  const { choice, options, custom, choose, pick } = useDateField(value, onChange);
  return <>
    <Field label="Date"><Select value={choice} options={options} onChange={choose}/></Field>
    {choice === 'custom' && <div className="dateCalendar">
      <DateRangeCalendar label="Choose dates" selected={custom} onSelect={pick} weekStartsOn={weekStartsOn()}/>
    </div>}
  </>;
}
