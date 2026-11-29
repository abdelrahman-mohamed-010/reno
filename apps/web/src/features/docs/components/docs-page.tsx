import { Fragment } from 'react';
import { Link, useParams } from 'react-router';
import { Button, Empty, Icon, Logo, Menu, MenuContent, MenuItem, MenuLabel, MenuPortal, MenuTrigger, PageHeader, RichText } from '@reno/ui';
import { WorkspacePage } from '@/features/app-shell';
import { docUrl, routes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { docGroups, type DocArticle, type DocSection } from '../lib/articles';

const articles = docGroups.flatMap(({ articles }) => articles);
const groupOf = (slug: string) => docGroups.find(({ articles: topics }) => topics.some((topic) => topic.slug === slug))?.title;
/** What each group on the Docs home is for. */
const groupHints: Record<string, string> = {
  'Using Reno': 'How Reno works, and how to set it up.',
  Integrations: 'The tools Reno checks claims against, undoes in, and sends alerts through.',
};

type NavigationProps = { active?: string; workspaceId?: string };

/** A topic's mark: its app's logo, or its icon. */
function TopicGlyph({ article, size }: { article: DocArticle; size: number }) {
  return article.provider ? <Logo name={article.provider} size={size}/> : <Icon name={article.icon ?? 'book'} size={size}/>;
}

/** Every other topic, from the article's breadcrumb row: the Docs home lists them all, so the article needs no side list. */
function DocsTopicMenu({ active, workspaceId }: NavigationProps) {
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button size="sm">Browse docs<Icon name="down" size={13}/></Button>
    </MenuTrigger>
    <MenuPortal>
      <MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-48 max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto">
        {docGroups.map(({ title, articles: topics }) => <div key={title}>
          <MenuLabel className="px-2 py-1 text-sm text-ink-3">{title}</MenuLabel>
          {topics.map((topic) => <MenuItem className="uiSelectItem" key={topic.slug} asChild>
            <Link to={workspaceHref(docUrl(topic.slug), workspaceId)} aria-current={topic.slug === active ? 'page' : undefined}>
              <TopicGlyph article={topic} size={14}/>{topic.navTitle ?? topic.title}
              {topic.slug === active && <span className="ml-auto"><Icon name="check" size={13}/></span>}
            </Link>
          </MenuItem>)}
        </div>)}
      </MenuContent>
    </MenuPortal>
  </Menu>;
}

/** The Docs home: every topic as a card, by group, like Templates. */
function DocsHome({ workspaceId }: { workspaceId?: string }) {
  return <div className="grid gap-(--space-10)">
    {docGroups.map(({ title, articles: topics }) => <section key={title} className="wfTemplateSet" aria-labelledby={`docs-${title}`}>
      <h2 id={`docs-${title}`}>{title}<span>{groupHints[title]}</span></h2>
      <div className="wfTemplates">
        {topics.map((topic) => <Link key={topic.slug} className="docCard" to={workspaceHref(docUrl(topic.slug), workspaceId)}>
          <span className="docCardGlyph"><TopicGlyph article={topic} size={16}/></span>
          <strong>{topic.title}</strong>
          <span className="docCardText">{topic.summary}</span>
          <span className="docCardAction">Read<Icon name="right" size={13}/></span>
        </Link>)}
      </div>
    </section>)}
  </div>;
}

/**
 * An article's sections in order. Steps (things to do) are numbered across the article and sit on one rail, like the
 * session timeline; the sections around them read as plain headings.
 */
function DocsSections({ sections }: { sections: DocSection[] }) {
  let step = 0;
  return <div className="docBody">
    {sections.map((section) => {
      if (section.step) step += 1;
      return <Fragment key={section.heading}>
        {section.step
          ? <section className="docStep" aria-label={`Step ${step}: ${section.heading}`}>
            <span className="docStepNumber" aria-hidden>{step}</span>
            <h2>{section.heading}</h2>
            <RichText>{section.body}</RichText>
          </section>
          : <section className="docSection">
            <h2>{section.heading}</h2>
            <RichText>{section.body}</RichText>
          </section>}
      </Fragment>;
    })}
  </div>;
}

function DocsArticle({ article, workspaceId }: { article: DocArticle; workspaceId?: string }) {
  const index = articles.indexOf(article);
  const [previous, next] = [articles[index - 1], articles[index + 1]];
  return <article className="docArticle">
    <div className="docCrumbs">
      <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-(--space-2)">
        <Link to={workspaceHref(routes.docs, workspaceId)} className="hover:text-ink">Docs</Link>
        <Icon name="right" size={12}/>
        <span className="truncate">{groupOf(article.slug)}</span>
      </nav>
      <DocsTopicMenu active={article.slug} workspaceId={workspaceId}/>
    </div>
    <header className="docHead">
      {article.provider && <span className="docHeadLogo"><Logo name={article.provider} size={22}/></span>}
      <h1>{article.title}</h1>
      <p>{article.summary}</p>
      <div className="flex flex-wrap gap-(--space-3) pt-(--space-2)">
        <Button asChild size="sm"><Link to={workspaceHref(article.action.path, workspaceId)}>{article.action.label}<Icon name="right" size={14}/></Link></Button>
      </div>
    </header>
    <DocsSections sections={article.sections}/>
    <nav aria-label="More docs" className="docPager">
      {previous ? <Link className="docPagerLink" to={workspaceHref(docUrl(previous.slug), workspaceId)}>
        <span>Previous</span><strong><Icon name="left" size={13}/>{previous.navTitle ?? previous.title}</strong>
      </Link> : <span/>}
      {next && <Link className="docPagerLink" data-next="" to={workspaceHref(docUrl(next.slug), workspaceId)}>
        <span>Next</span><strong>{next.navTitle ?? next.title}<Icon name="right" size={13}/></strong>
      </Link>}
    </nav>
  </article>;
}

export function DocsPage() {
  const { workspaceId } = useWorkspace();
  const { topic } = useParams();
  const article = topic ? articles.find(({ slug }) => slug === topic) : undefined;

  if (!topic) {
    return <WorkspacePage key="home">
      <PageHeader title="Docs" description="How Reno works, and how to set up your agents and tools."
        action={<Button asChild><Link to={workspaceHref(docUrl('link-agents'), workspaceId)}><Icon name="link" size={14}/>Link your first agent</Link></Button>}/>
      <DocsHome workspaceId={workspaceId}/>
    </WorkspacePage>;
  }
  return <WorkspacePage key={topic}>
    {article ? <DocsArticle article={article} workspaceId={workspaceId}/>
      : <div className="grid py-(--space-11)"><Empty icon="book" title="Article unavailable">
        <Link className="inlineLink" to={workspaceHref(routes.docs, workspaceId)}>Choose a topic from Docs.</Link>
      </Empty></div>}
  </WorkspacePage>;
}
