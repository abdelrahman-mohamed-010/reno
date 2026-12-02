import { Button, Code, DataList, Disclosure, DisclosureContent, DisclosureTrigger, Icon } from '@reno/ui';
import type { useReviewPane } from '../hooks/use-review-pane';

type Details = NonNullable<ReturnType<typeof useReviewPane>>['details'];

/**
 * The rest, folded away: the tool in words with its raw name once, the raw conversation ID behind a name, and anything
 * not said above. Nothing here repeats the header. Folded, it reads like the other sections' titles: "Details" on the
 * left, the tool (and where it ran) on the right, and the whole line opens it.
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
  const summary = [tool, environment].filter(Boolean).join(' · ');
  return <Disclosure className="reviewSection">
    <DisclosureTrigger asChild>
      <Button variant="ghost" className="sectionLabel detailsToggle">
        <span className="detailsTitle">Details<span className="detailsChevron" aria-hidden><Icon name="right" size={13}/></span></span>
        <span className="detailsSummary">{summary}</span>
      </Button>
    </DisclosureTrigger>
    <DisclosureContent><DataList layout="rows" items={items}/></DisclosureContent>
  </Disclosure>;
}
