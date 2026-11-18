import type { ComponentPropsWithoutRef, ReactNode } from 'react';
import { Avatar } from '../primitives/avatar';
import { RichText } from './markdown';
import { Icon, Logo, type IconName } from '../primitives/icon';

export function DataList({ items, ...props }: ComponentPropsWithoutRef<'dl'> & { items: { label: string; value: ReactNode }[] }) {
  return <dl className="properties" {...props}>
    {items.map(({ label, value }) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>;
}

export function Callout({ tone, icon, title, children }: {
  tone: 'warn' | 'bad'; icon: IconName; title: string; children: ReactNode;
}) {
  return <div className={`callout ${tone}`}><Icon name={icon} size={16}/><div><strong>{title}</strong><p>{children}</p></div></div>;
}

export function StatusDot() {
  return <span className="liveDot" aria-hidden="true"/>;
}

export function Skeleton({ className }: { className: string }) {
  return <span aria-hidden="true" className={`bg-mute-bg rounded-(--radius-input) ${className}`}/>;
}

export function MessageSurface({ service, destination, badge, actions, children }: {
  service: string; destination: string; badge?: string; actions?: ReactNode; children: ReactNode;
}) {
  return <div className="message">
    <div className="messageHead"><Logo name={service} size={14}/><strong>{destination}</strong>{badge && <span>{badge}</span>}</div>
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

export function MessagePlaceholder({ children }: { children: ReactNode }) {
  return <p className="px-(--space-6) py-(--space-5) text-ink-3">{children}</p>;
}
