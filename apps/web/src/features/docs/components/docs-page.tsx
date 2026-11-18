import { Link, useParams } from 'react-router';
import { Button, Empty, Icon, Logo, Menu, MenuContent, MenuItem, MenuLabel, MenuPortal, MenuTrigger, PageHeader, RichText } from '@reno/ui';
import { WorkspacePage } from '@/features/app-shell';
import { docUrl, routes, workspaceHref } from '@/lib/routing';
import { useWorkspace } from '@/lib/workspace';
import { docGroups, type DocArticle } from '../lib/articles';

const articles = docGroups.flatMap(({ articles }) => articles);

type NavigationProps = { active?: string; workspaceId?: string };

function DocsNavigation({ active, workspaceId }: NavigationProps) {
  return <nav aria-label="Documentation topics" className="sticky top-0 hidden self-start min-[980px]:grid content-start gap-5 py-(--space-8)">
    {docGroups.map(({ title, articles: topics }) => <div key={title}>
      <h2 className="mb-1 px-(--space-3) text-sm font-medium text-ink-3">{title}</h2>
      <ul>
        {topics.map(({ slug, title, navTitle = title, provider }) => <li key={slug}>
          <Link to={workspaceHref(docUrl(slug), workspaceId)} aria-current={slug === active ? 'page' : undefined}
            className="navItem py-1 leading-snug">
            {provider && <Logo name={provider} size={14}/>}{navTitle}
          </Link>
        </li>)}
      </ul>
    </div>)}
  </nav>;
}

function DocsTopicMenu({ active, workspaceId }: NavigationProps) {
  return <Menu modal={false}>
    <MenuTrigger asChild>
      <Button size="sm" className="min-[980px]:hidden">Browse docs<Icon name="down" size={13}/></Button>
    </MenuTrigger>
    <MenuPortal>
      <MenuContent align="end" sideOffset={4} className="uiSelectContent min-w-48 max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto">
        {docGroups.map(({ title, articles: topics }) => <div key={title}>
          <MenuLabel className="px-2 py-1 text-sm text-ink-3">{title}</MenuLabel>
          {topics.map(({ slug, title, navTitle = title, provider }) => <MenuItem className="uiSelectItem" key={slug} asChild>
            <Link to={workspaceHref(docUrl(slug), workspaceId)} aria-current={slug === active ? 'page' : undefined}>
              {provider && <Logo name={provider} size={14}/>}{navTitle}
              {slug === active && <span className="ml-auto"><Icon name="check" size={13}/></span>}
            </Link>
          </MenuItem>)}
        </div>)}
      </MenuContent>
    </MenuPortal>
  </Menu>;
}

function DocsArticle({ article, workspaceId }: { article: DocArticle; workspaceId?: string }) {
  return <article className="min-w-0 max-w-[660px] pt-(--space-6)">
    <PageHeader title={article.title} description={article.summary}/>
    <div className="grid gap-(--space-10)">
      {article.sections.map(({ heading, body }) => <section key={heading}>
        <h2 className="mb-2 text-lg font-semibold">{heading}</h2>
        <RichText>{body}</RichText>
      </section>)}
      <div className="border-t border-line pt-(--space-8)">
        <Button asChild size="sm"><Link to={workspaceHref(article.action.path, workspaceId)}>{article.action.label}<Icon name="right" size={14}/></Link></Button>
      </div>
    </div>
  </article>;
}

export function DocsPage() {
  const { workspaceId } = useWorkspace();
  const { topic } = useParams();
  const article = topic ? articles.find(({ slug }) => slug === topic) : articles[0];

  return <WorkspacePage key={topic}>
    <header className="flex min-h-9 items-center justify-between border-b border-line pb-2">
      <Link to={workspaceHref(routes.docs, workspaceId)} className="inline-flex items-center gap-2 font-semibold" aria-label="Docs home">
        <Icon name="book" size={16}/>Docs
      </Link>
      <DocsTopicMenu active={article?.slug} workspaceId={workspaceId}/>
    </header>
    <div className="grid min-[980px]:grid-cols-[176px_minmax(0,1fr)] min-[980px]:gap-(--space-11)">
      <DocsNavigation active={article?.slug} workspaceId={workspaceId}/>
      {article ? <DocsArticle article={article} workspaceId={workspaceId}/>
        : <div className="grid py-(--space-11)"><Empty icon="book" title="Article unavailable">Choose a topic from Docs.</Empty></div>}
    </div>
  </WorkspacePage>;
}
