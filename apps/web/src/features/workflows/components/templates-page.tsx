import { Button, Icon, PageHeader, StepChain, TemplateCard } from '@reno/ui';
import type { TemplateGroup } from '@reno/core';
import { chainOf } from '../nodes/registry';
import { useTemplatesPage } from '../hooks/use-workflows-page';

const groupHints: Record<TemplateGroup, string> = {
  Alerts: 'Tell you when something needs you.',
  Checks: 'Your own reasons to put an item in Needs attention.',
  'Follow-ups': 'Come back to something later.',
  'Auto-fix': 'Undo or correct after a cancel window, when you opt in or approve each time.',
  Digests: 'Summaries on a schedule or when a session ends.',
  Advanced: 'Complete playbooks that combine checks, approvals and follow-ups. Read each step before you turn one on.',
};

/** Every template, by group. Each one starts off; you fill in the blanks, then turn it on. */
export function TemplatesPage() {
  const page = useTemplatesPage();
  return <>
    <PageHeader title="Templates" description="Ready-made workflows. Each starts off with safe settings: fill in the blanks, then turn it on."
      action={<Button disabled={page.busy === 'blank'} onClick={page.createBlank}><Icon name="plus" size={14}/>Start blank</Button>}/>
    <div className="grid gap-(--space-8)">
      {page.groups.map(({ group, templates }) => <section key={group} className="wfTemplateSet" aria-labelledby={`group-${group}`}>
        <h2 id={`group-${group}`}>{group}<span>{groupHints[group]}</span></h2>
        <div className="wfTemplates">
          {templates.map((template) => <TemplateCard key={template.id} title={template.name} description={template.description}
            chain={<StepChain steps={chainOf(template.steps)} label={`${template.steps.length} steps`}/>} action="Use template"
            disabled={page.busy === template.id} onClick={() => void page.startFromTemplate(template.id)}/>)}
        </div>
      </section>)}
    </div>
  </>;
}
