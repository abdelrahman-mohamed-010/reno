import { Button, Field, Form, FormError, Input, Select, SettingRow, SettingsGroup } from '@reno/ui';
import { maxRedactionPatternLength, type RedactionMode, type RedactionRule } from '@reno/core';
import type { WorkspacePageProps } from '@/lib/workspace';
import { useRedactionRules } from '../hooks/use-redaction-rules';

const modeOptions: { value: RedactionMode; label: string }[] = [
  { value: 'prefix', label: 'Starts with' },
  { value: 'exact', label: 'Exact text' },
];

const placeholders: Record<RedactionMode, string> = { prefix: 'acme_live_', exact: 'internal.acme.corp' };

const ruleText = (rule: RedactionRule) => rule.mode === 'prefix'
  ? `Hides keys that start with ${rule.pattern}`
  : `Hides ${rule.pattern} wherever it appears, in any case`;

/**
 * Secret formats only this workspace uses. The collector already hides common keys (GitHub, Slack, AWS, …) on the
 * machine; these are hidden on the server before anything is saved, read by AI or sent by a workflow.
 */
export function RedactionRules(scope: WorkspacePageProps) {
  const rules = useRedactionRules(scope);
  return <SettingsGroup title="Your own secret formats"
    description="Reno already hides common keys (GitHub, Slack, AWS and more) on your machine. Add your company’s own key prefixes or private hostnames: Reno hides them before it saves new activity, and in everything workflows send.">
    {rules.rules.map((rule) => <SettingRow key={`${rule.mode}:${rule.pattern}`} label={rule.label ?? rule.pattern}
      description={ruleText(rule)}>
      <Button size="sm" disabled={rules.saving} onClick={() => void rules.remove(rule)}>Remove</Button>
    </SettingRow>)}

    <Form layout="stacked" className="redactionForm" onSubmit={rules.add}>
      <Field label="Match">
        <Select label="Match" value={rules.mode} onChange={rules.setMode} options={modeOptions}/>
      </Field>
      <Field label="Text" required>
        <Input value={rules.pattern} maxLength={maxRedactionPatternLength} placeholder={placeholders[rules.mode]} spellCheck={false}
          onChange={(event) => rules.setPattern(event.currentTarget.value)}/>
      </Field>
      <Field label="Name" optional>
        <Input value={rules.label} maxLength={60} placeholder="Internal API key" onChange={(event) => rules.setLabel(event.currentTarget.value)}/>
      </Field>
      <Button type="submit" variant="primary" disabled={rules.saving || rules.atLimit || !rules.pattern.trim()}>Add</Button>
      {rules.error && <FormError className="redactionFormError">{rules.error}</FormError>}
    </Form>

    <div className="redactionTester">
      <Field label="Try it" optional description="Paste text with a key in it to see what Reno would keep. Nothing you type here is saved.">
        <Input value={rules.sample} placeholder="Authorization: Bearer acme_live_98ab72cdef on internal.acme.corp" spellCheck={false}
          onChange={(event) => rules.setSample(event.currentTarget.value)}/>
      </Field>
      {rules.sample && <p className="redactionPreview" role="status">
        <span className="redactionVerdict">{rules.previewMatched ? 'Reno keeps' : 'Nothing to hide'}</span>
        <code className="redactionOutput">{rules.previewOutput}</code>
      </p>}
    </div>
  </SettingsGroup>;
}
