import { createContext, useContext, type ComponentPropsWithoutRef, type ReactNode } from 'react';
import { Avatar } from '../primitives/avatar';
import { RichText } from './markdown';
import { Icon, Logo, type IconName } from '../primitives/icon';

/** Labeled values: side by side in columns (`grid`), or one per row with the label first (`rows`). */
export function DataList({ items, layout = 'grid', ...props }: ComponentPropsWithoutRef<'dl'> & { items: { label: string; value: ReactNode }[]; layout?: 'grid' | 'rows' }) {
  return <dl className={layout === 'rows' ? 'properties rows' : 'properties'} {...props}>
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

const MessageBadge = createContext<string | undefined>(undefined);

/**
 * A message as it was sent, in a frame. There's no header bar: the item's title already says where it went, so the
 * frame doesn't repeat it. The author line carries the badge ("Edited by agent"), and the menu sits at its end, in the
 * frame's top corner, where it stays while the message loads or is edited.
 */
export function MessageSurface({ badge, menu, actions, children }: {
  badge?: string; menu?: ReactNode; actions?: ReactNode; children: ReactNode;
}) {
  return <MessageBadge.Provider value={badge}>
    <div className="message" data-menu={menu ? '' : undefined}>
      {menu && <div className="messageMenu">{menu}</div>}
      {children}
      {actions && <div className="flex flex-wrap items-center gap-2 px-(--space-6) pb-(--space-5)">{actions}</div>}
    </div>
  </MessageBadge.Provider>;
}

/** A message as people saw it: sent as `author`, and, when an agent wrote it, "via" that agent (whose logo is the avatar). */
export function MessageBody({ author, via, service, time, children }: {
  author: string; via?: string; service: string; time?: { text: string; dateTime: string }; children: ReactNode;
}) {
  const badge = useContext(MessageBadge);
  return <div className="messageContent">
    <Avatar name={author} appearance="message" decorative fallback={<Logo name={service} size={18}/>}/>
    {/* The full width beside the avatar, so a code block or a table spans the message, not just its first line. */}
    <div className="min-w-0 flex-1">
      <div className="messageAuthor">
        <strong>{author}</strong>{via && <span className="messageVia">via {via}</span>}
        {time && <time dateTime={time.dateTime}>{time.text}</time>}
        {badge && <span className="messageBadge">{badge}</span>}
      </div>
      {/* Text the agent wrote is Markdown (GitHub, Linear and Slack all use it); anything else renders as given. */}
      {typeof children === 'string' ? <div className="messageText"><RichText>{children}</RichText></div> : <p>{children}</p>}
    </div>
  </div>;
}

/** Lines of text while a message loads, in its place. */
export function MessageSkeleton({ label }: { label: string }) {
  return <div role="status" aria-label={label} className="messageSkeleton grid gap-(--space-3) px-(--space-6) py-(--space-5) motion-safe:animate-pulse">
    <Skeleton className="h-3 w-full"/><Skeleton className="h-3 w-4/5"/><Skeleton className="h-3 w-2/5"/>
  </div>;
}

export function MessagePlaceholder({ children }: { children: ReactNode }) {
  return <p className="messagePlaceholder px-(--space-6) py-(--space-5) text-ink-3">{children}</p>;
}
