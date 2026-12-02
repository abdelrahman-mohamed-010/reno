import { Avatar, Button, Field, Icon, IconButton, Input, type IconName } from '@reno/ui';
import { useGithubPicker, type GithubPickerKind } from '../hooks/use-github-picker';
import type { FormContext } from '../nodes/types';

const kindIcons: Record<GithubPickerKind, IconName> = {
  user: 'user',
  team: 'userPlus',
  repo: 'folderOpen',
  org: 'github',
};

const emptyCopy: Record<GithubPickerKind, { none: string; hint: string; listLabel: string }> = {
  user: { none: 'users', hint: 'Type @username to search any GitHub user.', listLabel: 'GitHub reviewer suggestions' },
  team: { none: 'teams', hint: 'No org teams returned — type a team slug and press Enter.', listLabel: 'GitHub team suggestions' },
  repo: { none: 'repositories', hint: 'Type owner/repo (e.g. acme/web) and press Enter.', listLabel: 'GitHub repository suggestions' },
  org: { none: 'organizations', hint: 'Type a GitHub organization name and press Enter.', listLabel: 'GitHub organization suggestions' },
};

/**
 * Chips + live autocomplete selector for GitHub reviewers (@user), org teams, repositories, and organizations.
 * Works with live GitHub search when connected, recent workspace repos/orgs even before connecting, and manual Enter/comma input.
 */
export function GithubPickerInput({
  kind, values, onChange, context, label, placeholder, description, error, optional = true, max = 15,
}: {
  kind: GithubPickerKind;
  values: string[];
  onChange: (next: string[]) => void;
  context: FormContext;
  label: string;
  placeholder: string;
  description: string;
  error?: string;
  optional?: boolean;
  max?: number;
}) {
  const picker = useGithubPicker({ kind, values, onChange, context, max });
  const copy = emptyCopy[kind];
  const displayDescription = picker.invalid ? `${picker.hint} Not saved: ${picker.invalid}` : description;

  return <Field label={label} optional={optional} error={error} description={displayDescription}>
    <div ref={picker.containerRef} className="wfGithubSearch">
      {values.length > 0 && <div className="wfPicks">
        {values.map((value) => <span key={value} className="wfPick">
          <span className="truncate">{picker.chipLabel(value)}</span>
          <IconButton icon="x" size="sm" label={`Remove ${value}`} onClick={() => picker.remove(value)}/>
        </span>)}
      </div>}
      <div className="wfGithubInputRow">
        <Input ref={picker.inputRef} value={picker.draft} placeholder={values.length >= max ? `Maximum ${max} added` : placeholder}
          disabled={values.length >= max} autoComplete="off"
          onFocus={() => picker.setOpen(true)}
          onChange={(event) => picker.onInputChange(event.currentTarget.value)}
          onKeyDown={picker.onKeyDown}
          onBlur={picker.onBlur}/>
      </div>
      {picker.showMenu && <div className="wfGithubMenu uiScroll" role="listbox" aria-label={copy.listLabel}>
        {!picker.canQuery && <p className="wfSlackEmpty">Connect GitHub to search automatically, or press Enter to add manually.</p>}
        {picker.canQuery && picker.error && <p className="wfSlackEmpty">{picker.error}</p>}
        {picker.canQuery && picker.loading && !picker.suggestions.length && <p className="wfSlackEmpty">Searching GitHub…</p>}
        {picker.suggestions.map((entry, index) => <Button key={`${entry.label}:${entry.value}`} variant="ghost" role="option"
          aria-selected={index === picker.active} className="wfSlackOption"
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => picker.setActiveIndex(index)}
          onClick={() => picker.pick(entry.value)}>
          {entry.avatarUrl
            ? <Avatar name={entry.value} src={entry.avatarUrl} appearance="account" decorative/>
            : <Icon name={kindIcons[kind]} size={14}/>}
          <span className="wfSlackName">{entry.label}</span>
          {entry.detail && <span className="wfSlackDetail">{entry.detail}</span>}
        </Button>)}
        {picker.canAddManual && <Button variant="ghost" role="option"
          aria-selected={picker.active === picker.suggestions.length} className="wfSlackOption"
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => picker.setActiveIndex(picker.suggestions.length)}
          onClick={() => picker.pick(picker.normalizedDraft)}>
          <Icon name="plus" size={14}/>
          <span className="wfSlackName">Add {picker.chipLabel(picker.normalizedDraft)}</span>
        </Button>}
        {picker.canQuery && !picker.loading && !picker.suggestions.length && !picker.canAddManual && !picker.error && <p className="wfSlackEmpty">
          {picker.cleanDraft ? `No matching GitHub ${copy.none} for “${picker.cleanDraft}”.` : copy.hint}
        </p>}
      </div>}
    </div>
  </Field>;
}
