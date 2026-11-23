import { Link } from 'react-router';
import { Button, Empty } from '@reno/ui';
import { WorkspaceMobileHeader, WorkspacePage } from '@/features/app-shell';
import { routes, workspaceHref } from '@/lib/routing';
import { useActionPage } from '../hooks/use-action-page';
import { ReviewPane } from './review-pane';
import { ActivitySkeleton } from './skeletons';

export function ActionPage() {
  const { record, workspaceId, loading, href, goBack, review, openItem } = useActionPage();
  if (!record) return <WorkspacePage>
    {loading ? <ActivitySkeleton/>
      : <Empty icon="inbox" title="Page unavailable" action={<Button asChild><Link to={workspaceHref(routes.inbox, workspaceId)}>Back to inbox</Link></Button>}>
        This page or action couldn’t be found.
      </Empty>}
  </WorkspacePage>;
  const { item, session } = record;
  return <>
    <WorkspaceMobileHeader/>
    <div className="flex min-h-0 grow flex-col [&_.detail]:grow">
      <ReviewPane item={item} session={session} viewTitle="Action review" total={1} index={0}
        sessionHref={href} openItem={openItem} onMove={() => {}} onBack={goBack} onReview={review}/>
    </div>
  </>;
}
