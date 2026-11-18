import { useId, type ReactNode } from 'react';
import { Icon } from '../primitives/icon';

export function SetupSteps({ children }: { children: ReactNode }) {
  return <div className="steps">{children}</div>;
}

export function SetupStep({ number, complete, title, children }: {
  number?: number; complete?: boolean; title: string; children: ReactNode;
}) {
  const titleId = useId();
  return <section className="step" aria-labelledby={titleId}>
    <span aria-hidden="true" className={`stepNumber ${complete ? 'bg-ok-bg text-ok' : ''}`}>
      {complete || !number ? <Icon name="check" size={13}/> : number}
    </span>
    <div>
      <h2 id={titleId} className="wrap-anywhere">{title}</h2>
      {children}
    </div>
  </section>;
}
