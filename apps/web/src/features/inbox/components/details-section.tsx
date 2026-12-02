import { Button, Code, DataList, Disclosure, DisclosureContent, DisclosureTrigger, Icon } from '@reno/ui';
import type { useReviewPane } from '../hooks/use-review-pane';

type Details = NonNullable<ReturnType<typeof useReviewPane>>['details'];

/**
 * The rest, folded away: the tool in words with its raw name once, the raw conversation ID behind a name, and anything
 * not said above. Nothing here repeats the header.
 */
export function DetailsSection({ details }: { details: Details }) {
  const { tool, rawTool, conversation, repo, environment, live, slackLookup } = details;
  const items = [
    { label: 'Tool', value: <span className="grid justify-items-start gap-1"><span>{tool}</span>{tool !== rawTool && <Code>{rawTool}</Code>}</span> },
    ...conversation ? [{ label: 'Slack conversation', value: <span className="grid justify-items-start gap-1">
      <Code>{conversation}</Code>
      {slackLookup?.message && <span className="text-ink-3" role="status">{slackLookup.message}</span>}
      {slackLookup?.retry && <Button size="sm" onClick={slackLookup.retry}>Look up the name again</Button>}
    </span> }] : [],
    ...repo ? [{ label: 'Repository', value: repo }] : [],
    ...environment ? [{ label: 'Environment', value: environment }] : [],
    ...live ? [{ label: 'Still there?', value: <span className="text-ink-2">{live}</span> }] : [],
  ];
  return <Disclosure className="reviewSection">
    <DisclosureTrigger asChild>
      <Button variant="ghost" size="sm" className="group h-auto justify-start gap-2 px-0 font-semibold text-ink-2">
        <span className="shrink-0 transition-transform group-data-[state=open]:rotate-90" aria-hidden><Icon name="right" size={13}/></span>Details
      </Button>
    </DisclosureTrigger>
    <DisclosureContent className="pt-2"><DataList layout="rows" items={items}/></DisclosureContent>
  </Disclosure>;
}
