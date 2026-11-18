import type { ChangeEvent, Ref } from 'react';
import { Avatar, type AvatarProps } from '../primitives/avatar';
import { Button } from '../primitives/button';
import { Input } from '../primitives/inputs';

export function AvatarUpload({ avatar, fileInput, accept, testId, disabled, reading, onChoose, onRemove, onChange }: {
  avatar: AvatarProps;
  fileInput: Ref<HTMLInputElement>;
  accept: string;
  testId?: string;
  disabled: boolean;
  reading: boolean;
  onChoose: () => void;
  onRemove: () => void;
  onChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  return <div className="flex flex-wrap items-center gap-(--space-4)">
    <Avatar {...avatar}/>
    <Button onClick={onChoose} disabled={disabled}>{reading ? 'Reading image…' : avatar.src ? 'Change logo' : 'Upload logo'}</Button>
    {avatar.src && <Button variant="ghost" disabled={disabled} onClick={onRemove}>Remove logo</Button>}
    <Input hidden className="hidden" ref={fileInput} type="file" data-testid={testId} accept={accept} onChange={onChange}/>
  </div>;
}
