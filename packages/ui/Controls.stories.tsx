import type { Meta, StoryObj } from '@storybook/react-vite';
import { Suspense, useState } from 'react';
import {
  ActivityCard, ActivitySection, Avatar, Button, Callout, CheckboxOption, Chip, Code, Confirm, DataList, DateRangeCalendar, Empty, Field, Form,
  FormActions, Icon, IconButton, IdentityTag, Input, Kbd, Logo, MarkdownEditor, MessageBody, MessageSkeleton, MessageSurface, Modal, Select, SlackTextEditor,
  SettingRow, SettingsGroup, Skeleton, Switch,
} from './index';

const meta = { title: 'Reno/Controls', component: Button } satisfies Meta<typeof Button>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Buttons: Story = {
  render: () => <div className="flex flex-wrap items-center gap-3">
    <Button>Default</Button><Button variant="primary">Primary</Button><Button variant="brand">Brand</Button>
    <Button variant="ghost">Ghost</Button><Button variant="danger">Danger</Button><Button disabled>Disabled</Button>
    <Button size="sm"><Icon name="check" size={14}/>Small <Kbd>E</Kbd></Button><IconButton boxed icon="moon" label="Switch theme"/>
  </div>,
};

export const Status: Story = {
  render: () => <div className="flex flex-wrap items-center gap-3">
    <Chip tone="ok" icon="good">Verified</Chip><Chip tone="warn" icon="alert">Not verified</Chip>
    <Chip tone="bad" icon="search">Never happened</Chip><Chip tone="bad" icon="bad">Failed</Chip>
    <Chip tone="bad" icon="bad">Contradicted</Chip><Chip tone="warn" icon="help">Can’t tell</Chip><Chip tone="info" icon="clock">Checking</Chip>
    <Chip tone="outline">Captured</Chip><Chip tone="merge" icon="pr">Merged</Chip>
    <Chip tone="brand">Demo</Chip>
  </div>,
};

export const Callouts: Story = {
  render: () => <div className="grid max-w-md gap-3">
    <Callout size="sm">Invite the bot to a Slack channel with <Code>/invite</Code>, then refresh the list.</Callout>
    <Callout tone="warn" title="Limited access">This connection can check public channels.</Callout>
    <Callout tone="bad" title="Connection failed">Check the bot token and try again.</Callout>
    <Callout tone="ok" title="Destination saved">New alerts will go to #releases.</Callout>
  </div>,
};

function FormControls() {
  const [app, setApp] = useState('all');
  const [checked, setChecked] = useState(true);
  return <Form className="max-w-sm" onSubmit={(event) => event.preventDefault()}>
    <Field label="App">
      <Select value={app} onChange={setApp} options={[
        { value: 'all', label: 'All apps' }, { value: 'slack', label: 'Slack', app: 'slack' },
        { value: 'github', label: 'GitHub', app: 'github' },
      ]}/>
    </Field>
    <Switch label="Problem alerts" checked={checked} onChange={setChecked}/>
    <Switch label="Unavailable" checked={false} disabled onChange={() => {}}/>
    <Field label="Repository" required description="Use the owner/repository format."><Input placeholder="owner/repo"/></Field>
    <Field label="Project" optional error="Use the project ID from settings."><Input defaultValue="Example Project"/></Field>
    <CheckboxOption label="GitHub" checked={checked} onChange={setChecked} icon={<Logo name="github" size={14}/>}/>
  </Form>;
}
export const Forms: Story = { render: () => <FormControls/> };

function DialogControls() {
  const [open, setOpen] = useState(false);
  return <div className="flex gap-3">
    <Button onClick={() => setOpen(true)}>Connect GitHub</Button>
    <Modal open={open} onOpenChange={setOpen} title="Connect GitHub" description="Enter a read-only token.">
      <Field label="Access token"><Input type="password"/></Field>
      <FormActions><Button variant="primary" onClick={() => setOpen(false)}>Done</Button></FormActions>
    </Modal>
    <Confirm label="Revoke machine" description="The machine will stop sending activity." onConfirm={() => {}}/>
  </div>;
}
export const Dialogs: Story = { render: () => <DialogControls/> };
export const Content: Story = { render: () => <div className="grid gap-4">
  <div className="flex items-center gap-4">{['claude', 'slack', 'github', 'linear', 'vercel'].map((name) => <Logo key={name} name={name} size={22}/>)}</div>
  <p>Inspect <Code>git push</Code> and press <Kbd>E</Kbd> to review.</p>
  <Empty icon="inbox" title="You’re caught up">Items that need a closer look will appear here.</Empty>
</div> };

export const SettingsAndActivity: Story = { render: () => <div className="grid max-w-md gap-3">
  <SettingsGroup title="Workspace"><SettingRow label="Devices" description="Manage linked devices."><Button>Manage</Button></SettingRow></SettingsGroup>
  <DataList items={[{ label: 'Tool', value: <Code>git push</Code> }, { label: 'Result', value: 'Succeeded' }]}/>
  <Skeleton className="h-3 w-2/5"/>
</div> };

export const Avatars: Story = { render: () => <div className="flex items-center gap-4">
  <Avatar name="Personal" size="sm"/>
  <Avatar name="Product workspace"/>
  <Avatar name="Engineering" src="data:image/png;base64,broken" size="lg"/>
  <Avatar name="Account" appearance="account" fallback={<Icon name="user" size={14}/>}/>
  <Avatar name="Claude Code" appearance="message" fallback={<Logo name="claude" size={18}/>}/>
</div> };

const capturedTime = { text: '14:05', dateTime: '2026-01-10T14:05:00Z' };
export const ReviewCard: Story = { render: () => <ActivityCard service="slack" title="Post to Slack" destination="#design" date="Jan 10"
  time={capturedTime} author={{ name: 'Claude Code', service: 'claude' }}
  identity={<IdentityTag label="feat/design" initial="D"/>} status={<Chip icon="clock">Pending review</Chip>}
  facts={[{ icon: 'check', label: 'Tool call succeeded' }]}
  actions={<Button variant="primary">Mark reviewed</Button>}>
  <ActivitySection title="Message as sent" detail="Post message">
    <MessageSurface service="slack" destination="#design">
      <MessageBody service="claude" author="Claude Code" time={capturedTime}>The component preview is ready for review.</MessageBody>
    </MessageSurface>
  </ActivitySection>
  <ActivitySection title="Captured action">
    <DataList items={[{ label: 'Tool', value: <Code>Post message</Code> }, { label: 'Destination', value: '#design' }, { label: 'Result', value: 'Succeeded' }]}/>
  </ActivitySection>
</ActivityCard> };

function CalendarControls() {
  const [range, setRange] = useState<{ from?: Date; to?: Date } | undefined>({ from: new Date(2026, 10, 10), to: new Date(2026, 10, 14) });
  return <div className="inline-block rounded-(--radius-frame) border border-line bg-panel p-3">
    <DateRangeCalendar label="Choose dates" latest={new Date(2026, 10, 19)} selected={range?.from ? { from: range.from, to: range.to } : undefined} onSelect={setRange}/>
  </div>;
}
export const Calendar: Story = { render: () => <CalendarControls/> };

const comment = 'The retry fix is merged in **#418**. Checkout calls now time out after `8s` and retry once.\n\n- Raised the payment provider timeout\n- Added a single retry';
function CommentEditing() {
  const [draft, setDraft] = useState(comment);
  return <div className="grid max-w-xl gap-4">
    <MessageSurface service="github" destination="acme/storefront#418">
      <MessageBody service="claude" author="Maya Chen" via="Claude Code" time={{ text: '09:42', dateTime: '2026-11-20T09:42:00Z' }}>{comment}</MessageBody>
    </MessageSurface>
    <MessageSurface service="github" destination="acme/storefront#418" badge="Editing">
      <Form className="gap-0" onSubmit={(event) => event.preventDefault()}>
        <Suspense fallback={<MessageSkeleton label="Loading the editor"/>}><MarkdownEditor value={draft} onChange={setDraft}/></Suspense>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2">
          <Button size="sm">Cancel</Button><Button size="sm" type="submit" variant="primary">Save changes</Button>
        </div>
      </Form>
    </MessageSurface>
  </div>;
}
export const CommentEditor: Story = { render: () => <CommentEditing/> };

function SlackEditing() {
  const [draft, setDraft] = useState('@Sam Rivera *#42 is merged* and CI is green. Release notes: <https://acme.dev/notes|here>.');
  return <div className="grid max-w-xl gap-4">
    <MessageSurface service="slack" destination="#eng" badge="Editing">
      <Form className="gap-0" onSubmit={(event) => event.preventDefault()}>
        <SlackTextEditor value={draft} onChange={setDraft}/>
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-3 py-2">
          <Button size="sm">Cancel</Button><Button size="sm" type="submit" variant="primary">Save changes</Button>
        </div>
      </Form>
    </MessageSurface>
  </div>;
}
export const SlackMessageEditor: Story = { render: () => <SlackEditing/> };
