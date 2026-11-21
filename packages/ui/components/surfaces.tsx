import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { Avatar } from '../primitives/avatar';
import { RichText } from './markdown';
import { Icon, Logo, type IconName } from '../primitives/icon';

export function DataList({ items, ...props }: ComponentPropsWithoutRef<'dl'> & { items: { label: string; value: ReactNode }[] }) {
  return <dl className="properties" {...props}>
    {items.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

const calloutTones = {
  info: { icon: 'info', surface: 'border-transparent bg-panel-2', iconColor: 'text-ink-3' },
  ok: { icon: 'good', surface: 'border-(--ok-line) bg-ok-bg', iconColor: 'text-ok' },
  warn: { icon: 'alert', surface: 'border-(--warn-line) bg-warn-bg', iconColor: 'text-warn' },
  bad: { icon: 'bad', surface: 'border-(--bad-line) bg-bad-bg', iconColor: 'text-bad' },
} satisfies Record<string, { icon: IconName; surface: string; iconColor: string }>;

export function Callout({ tone = 'info', icon, title, children, role, size = 'md', className = '' }: {
  tone?: keyof typeof calloutTones; icon?: IconName; title?: string; children: ReactNode;
  role?: 'alert' | 'status'; size?: 'sm' | 'md'; className?: string;
}) {
  const style = calloutTones[tone];
  const spacing = size === 'sm' ? 'gap-2 px-3 py-2 text-sm' : 'gap-(--space-7) px-(--space-6) py-(--space-5)';
  return <div role={role} className={`flex items-start rounded-(--radius-card) border ${style.surface} ${spacing} ${className}`}>
    <span className={`mt-0.5 shrink-0 ${style.iconColor}`}><Icon name={icon ?? style.icon} size={size === 'sm' ? 14 : 16}/></span>
    <div className="min-w-0 wrap-anywhere">
      {title && <strong className="mb-(--space-1) block font-semibold">{title}</strong>}
      <div className="text-ink-2">{children}</div>
    </div>
  </div>;
}

export function StatusDot() {
  return <span className="liveDot" aria-hidden="true"/>;
}

export function Skeleton({ className }: { className: string }) {
  return <span aria-hidden="true" className={`bg-mute-bg rounded-(--radius-input) ${className}`}/>;
}

export function MessageSurface({ service, destination, badge, showBadgeOnMobile, menu, actions, children }: {
  service: string; destination: string; badge?: string; showBadgeOnMobile?: boolean;
  menu?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return <div className="message">
    <div className="messageHead"><Logo name={service} size={14}/><strong>{destination}</strong>
      {badge && <span data-show-mobile={showBadgeOnMobile || undefined}>{badge}</span>}
      {/* The badge already sits at the end; the menu follows it instead of splitting the space. */}
      {menu && <div className={badge ? 'shrink-0' : 'ml-auto shrink-0'}>{menu}</div>}
    </div>
    {children}
    {actions && <div className="flex flex-wrap items-center gap-2 px-(--space-6) pb-(--space-5)">{actions}</div>}
  </div>;
}

/** A message as people saw it: sent as `author`, and, when an agent wrote it, "via" that agent (whose logo is the avatar). */
export function MessageBody({ author, via, service, time, children }: {
  author: string; via?: string; service: string; time?: { text: string; dateTime: string }; children: ReactNode;
}) {
  return <div className="messageContent">
    <Avatar name={author} appearance="message" decorative fallback={<Logo name={service} size={18}/>}/>
    <div className="min-w-0">
      <div className="messageAuthor"><strong>{author}</strong>{via && <span className="messageVia">via {via}</span>}{time && <time dateTime={time.dateTime}>{time.text}</time>}</div>
      {/* Text the agent wrote is Markdown (GitHub, Linear and Slack all use it); anything else renders as given. */}
      {typeof children === 'string' ? <div className="messageText"><RichText>{children}</RichText></div> : <p>{children}</p>}
    </div>
  </div>;
}

/** Lines of text while a message loads, in its place. */
export function MessageSkeleton({ label }: { label: string }) {
  return <div role="status" aria-label={label} className="grid gap-(--space-3) px-(--space-6) py-(--space-5) motion-safe:animate-pulse">
    <Skeleton className="h-3 w-full"/><Skeleton className="h-3 w-4/5"/><Skeleton className="h-3 w-2/5"/>
  </div>;
}

export function MessagePlaceholder({ children }: { children: ReactNode }) {
  return <p className="px-(--space-6) py-(--space-5) text-ink-3">{children}</p>;
}
