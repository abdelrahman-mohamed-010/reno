import { Button, Code, DataList, Disclosure, DisclosureContent, DisclosureTrigger, Icon } from '@reno/ui';
import type { useReviewPane } from '../hooks/use-review-pane';

type Details = NonNullable<ReturnType<typeof useReviewPane>>['details'];

/**
 * The rest, folded away: the tool in words with its raw name once, the raw conversation ID behind a name, and anything
 * not said above. Nothing here repeats the header.
 */
export function DetailsSection({ details }: { details: Details }) {
  const { tool, rawTool, conversation, repo, environment, live, slackLookup, theirTime } = details;
  const items = [
    { label: 'Tool', value: <span className="grid justify-items-start gap-1"><span>{tool}</span>{tool !== rawTool && <Code>{rawTool}</Code>}</span> },
    ...conversation ? [{ label: 'Slack conversation', value: <span className="grid justify-items-start gap-1">
      <Code>{conversation}</Code>
      {slackLookup?.message && <span className="text-ink-3" role="status">{slackLookup.message}</span>}
      {slackLookup?.retry && <Button size="sm" onClick={slackLookup.retry}>Look up the name again</Button>}
    </span> }] : [],
    ...theirTime ? [{ label: 'Their time', value: theirTime }] : [],
    ...repo ? [{ label: 'Repository', value: repo }] : [],
    ...environment ? [{ label: 'Environment', value: environment }] : [],
    ...live ? [{ label: 'Still there?', value: <span className="text-ink-2">{live}</span> }] : [],
  ];
  return <Disclosure className="reviewSection">
    <DisclosureTrigger asChild>
      <Button variant="ghost" size="sm" className="group -mx-2 h-auto justify-start gap-1.5 px-2 font-semibold text-ink">
        Details<span className="shrink-0 text-ink-3 transition-transform -rotate-90 group-data-[state=open]:rotate-0" aria-hidden><Icon name="down" size={13}/></span>
      </Button>
    </DisclosureTrigger>
    <DisclosureContent className="pt-(--space-5)"><DataList layout="rows" items={items}/></DisclosureContent>
  </Disclosure>;
}
