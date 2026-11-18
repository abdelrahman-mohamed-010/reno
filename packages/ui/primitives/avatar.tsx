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
