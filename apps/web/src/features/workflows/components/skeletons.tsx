// Placeholders while workflow screens load: the same shapes as what's coming, softly pulsing, so the page doesn't jump
// when the real content arrives. Screen readers hear one "Loading …" for each.
import { DataTable, LoadingRegion, Skeleton, TableCell, TableHead, TableRow, type Column } from '@reno/ui';

const pulse = 'motion-safe:animate-pulse';

/** The workflow cards: steps and a switch on top, a name, and its last run. */
export function WorkflowListSkeleton() {
  return <LoadingRegion label="Loading workflows" className={`wfTemplates ${pulse}`}>
    {['w-4/5', 'w-3/5', 'w-2/3'].map((width) => <div key={width} className="wfCard">
      <div className="wfCardTop"><Skeleton className="h-6 w-24"/><Skeleton className="h-5 w-9 rounded-full"/></div>
      <div className="grid flex-1 content-start gap-2"><Skeleton className={`h-4 ${width}`}/><Skeleton className="h-4 w-2/5"/></div>
      <Skeleton className="h-3 w-32"/>
    </div>)}
  </LoadingRegion>;
}

/** The runs table, with its real header and a few rows. */
export function RunsTableSkeleton({ columns, showWorkflow }: { columns: Column[]; showWorkflow: boolean }) {
  return <LoadingRegion label="Loading runs" className={pulse}>
    <DataTable label="Loading runs">
      <TableHead columns={columns}/>
      <tbody>
        {['w-52', 'w-40', 'w-60', 'w-44', 'w-56'].map((width, row) => <TableRow key={row}>
          {showWorkflow && <TableCell><span className="flex"><Skeleton className="h-3 w-24"/></span></TableCell>}
          <TableCell><span className="flex"><Skeleton className="h-5 w-[72px] rounded-full"/></span></TableCell>
          <TableCell><span className="flex"><Skeleton className={`h-3 ${width}`}/></span></TableCell>
          <TableCell hideOnMobile><span className="flex"><Skeleton className="h-3 w-10"/></span></TableCell>
          <TableCell align="end" hideOnMobile><span className="flex justify-end"><Skeleton className="h-3 w-6"/></span></TableCell>
        </TableRow>)}
      </tbody>
    </DataTable>
  </LoadingRegion>;
}

/** A run: its title and status, then a few plain lines where its steps go. */
export function RunDetailSkeleton() {
  return <LoadingRegion label="Loading the run" className={`wfRuns ${pulse}`}>
    <Skeleton className="h-7 w-24"/>
    <div className="wfRunHead">
      <div className="grid gap-(--space-3)"><Skeleton className="h-6 w-72 max-w-full"/><Skeleton className="h-3 w-40"/></div>
    </div>
    <div className="grid gap-(--space-6)">
      {['w-56', 'w-72', 'w-48'].map((width) => <div key={width} className="grid gap-(--space-2)"><Skeleton className="h-3 w-32"/><Skeleton className={`h-3 ${width} max-w-full`}/></div>)}
    </div>
  </LoadingRegion>;
}

/** The canvas while the workflow loads: just the empty canvas. Its steps aren't known yet, so none are drawn. */
export function CanvasSkeleton() {
  return <LoadingRegion label="Loading the workflow" className="wfBody wfCanvasSkeleton"/>;
}

/** A conversation with Reno: your message, then its reply. */
export function ChatSkeleton() {
  return <LoadingRegion label="Loading the conversation" className={`grid gap-(--space-6) ${pulse}`}>
    <Skeleton className="h-9 w-56 justify-self-end rounded-(--radius-frame)"/>
    <div className="grid gap-(--space-2)">
      <Skeleton className="h-3 w-44"/><Skeleton className="h-3 w-36"/><Skeleton className="h-3 w-52"/>
    </div>
    <div className="grid gap-(--space-2)"><Skeleton className="h-3 w-full"/><Skeleton className="h-3 w-4/5"/></div>
  </LoadingRegion>;
}

/** Recent events to dry run on. */
export function EventListSkeleton() {
  return <LoadingRegion label="Finding recent events" className={`wfCandidates ${pulse}`}>
    {['w-44', 'w-36', 'w-52'].map((width, row) => <div key={row} className="wfCandidate grid gap-(--space-2) px-(--space-4) py-(--space-3)">
      <Skeleton className={`h-3 ${width}`}/><Skeleton className="h-2 w-24"/>
    </div>)}
  </LoadingRegion>;
}

/** Slack members or channels. */
export function SlackListSkeleton({ label }: { label: string }) {
  return <LoadingRegion label={label} className={`grid gap-(--space-1) py-(--space-1) ${pulse}`}>
    {['w-28', 'w-24', 'w-36', 'w-28', 'w-32'].map((width, row) => <div key={row} className="flex items-center gap-(--space-3) px-(--space-3) py-(--space-2)">
      <Skeleton className={`h-3 ${width}`}/><Skeleton className="h-2 w-12"/>
    </div>)}
  </LoadingRegion>;
}
