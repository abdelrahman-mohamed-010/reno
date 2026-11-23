import type { ReactNode } from 'react';
import { Avatar } from '../primitives/avatar';
import { Button } from '../primitives/button';
import { Chip, type Tone } from '../primitives/feedback';
import { Icon, Logo } from '../primitives/icon';

export function PageHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <header className="pageHeader"><div><h1>{title}</h1><p>{description}</p></div>{action}</header>;
}

export function SettingsGroup({ children, title, description, danger }: {
  children: ReactNode; title?: string; description?: string;
  /** Irreversible actions, such as deleting a workspace: drawn in red. */
  danger?: boolean;
}) {
  return <section className={danger ? 'settingsBlock dangerZone' : 'settingsBlock'}>
    {title && <h2>{title}</h2>}
    {description && <p className="settingsDescription">{description}</p>}
    {children}
  </section>;
}

export function SettingRow({ label, description, className, labelClassName, children }: {
  label: ReactNode; description?: ReactNode; className?: string; labelClassName?: string; children?: ReactNode;
}) {
  const title = <strong className={labelClassName}>{label}</strong>;
  return <div className={['settingRow', className].filter(Boolean).join(' ')}>
    {description === undefined ? title : <div className={labelClassName && 'min-w-0 grow'}>{title}<p>{description}</p></div>}
    {children}
  </div>;
}

export function IntegrationList({ children }: { children: ReactNode }) {
  return <div className="integrationList">{children}</div>;
}

export function IntegrationRow({ service, label, description, status, tone, onClick }: {
  service: string; label: string; description: string; status: string; tone: Tone; onClick: () => void;
}) {
  return <Button variant="ghost" className="integrationRow" onClick={onClick}>
    <Avatar name={label} appearance="integration" decorative fallback={<Logo name={service} size={22}/>}/>
    <span className="integrationText"><strong>{label}</strong><span>{description}</span></span>
    <Chip tone={tone}>{status}</Chip><Icon name="right" size={16}/>
  </Button>;
}

export function NoticePanel({ title, children, action, role }: {
  title: string; children: ReactNode; action?: ReactNode; role?: 'status';
}) {
  return <div className="permissionBox" role={role}>
    <strong>{title}</strong><p>{children}</p>{action}
  </div>;
}
