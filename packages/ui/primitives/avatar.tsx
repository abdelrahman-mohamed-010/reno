import type { ReactNode } from 'react';
import { Avatar as RadixAvatar } from 'radix-ui';

const workspaceSizes = {
  sm: 'size-[22px] text-xs',
  md: 'size-7 text-sm',
  lg: 'size-14 text-xl',
};
const appearances = {
  workspace: 'rounded-(--radius-card) bg-brand-soft font-semibold text-brand',
  account: 'size-[22px] rounded-full bg-panel text-ink-2',
  /** A person beside their name in a row of properties (an issue's assignee): smaller, ringed to show on any background. */
  person: 'size-[18px] rounded-full bg-panel-2 text-[10px] font-semibold text-ink-2 shadow-[0_0_0_1px_var(--line)]',
  session: 'sessionGlyph',
  message: 'messageAvatar',
  activity: 'appIcon',
  integration: 'integrationLogo border-0 bg-transparent',
};

export type AvatarProps = {
  name: string;
  src?: string;
  fallback?: ReactNode;
  decorative?: boolean;
  appearance?: keyof typeof appearances;
  size?: keyof typeof workspaceSizes;
};

export function Avatar({ name, src, fallback, decorative, appearance = 'workspace', size = 'md' }: AvatarProps) {
  const initial = [...name.trim()][0]?.toLocaleUpperCase();
  const label = decorative || !name.trim() ? undefined : name;
  return <RadixAvatar.Root
    role={label ? 'img' : undefined} aria-label={label} aria-hidden={!label || undefined}
    className={`inline-grid shrink-0 place-items-center overflow-hidden ${appearances[appearance]} ${appearance === 'workspace' ? workspaceSizes[size] : ''}`}>
    {src && <RadixAvatar.Image src={src} alt="" className="size-full object-contain"/>}
    <RadixAvatar.Fallback asChild>
      <span aria-hidden="true">{fallback ?? initial}</span>
    </RadixAvatar.Fallback>
  </RadixAvatar.Root>;
}
