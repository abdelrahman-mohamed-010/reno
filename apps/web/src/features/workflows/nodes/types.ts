import type { ComponentType } from 'react';
import type { StepGlyph, StepTone } from '@reno/ui';
import type { IntegrationProvider, NodeSettings, NodeType, Port, WorkflowIssue } from '@reno/core';
import type { Id } from '@/lib/convex';

/** What a settings form needs to know about the workspace and the workflow it is in. */
export type FormContext = {
  workspaceId?: Id<'workspaces'>;
  connected: ReadonlySet<IntegrationProvider>;
  /** Your own Slack account is added, so Reno can delete what the agent sent to Slack as you. */
  slackAccount?: boolean;
  /** The workflow's trigger, which decides what the event carries. */
  triggerType?: NodeType;
  timeZone: string;
  /** Problems for this step, by settings field. */
  issues: Record<string, string>;
};

export type FormProps<T extends NodeType> = {
  settings: NodeSettings<T>;
  /** `coalesce` names the field being typed in, so each keystroke isn't its own undo step. */
  onChange: (settings: NodeSettings<T>, coalesce?: string) => void;
  context: FormContext;
};

/** A note on the step, shown in the inspector. */
export type StepNote = { tone: 'info' | 'warn' | 'bad'; title?: string; text: string };

/**
 * One node type in the editor. Ports, the settings schema and what the step needs come from packages/core
 * (`nodeSpecs`, `nodeSettings`); this adds how the editor shows and edits it. Adding a node type is one entry here and
 * one in core: the canvas, the picker, the inspector and validation all read the registry.
 */
export type NodeEntry<T extends NodeType = NodeType> = {
  type: T;
  /** What the step does, from the person's side: "Send a Slack message". */
  label: string;
  /** One line for the step picker. */
  description: string;
  glyph: StepGlyph;
  /** Overrides the tone the category gives, such as red for steps that delete. */
  tone?: StepTone;
  /** Extra words people may search for. */
  keywords?: string[];
  /** The line under the step on the canvas, from its settings. */
  summary(settings: NodeSettings<T>): string | undefined;
  /** An output's label when it depends on the settings, such as "More than 5". */
  portLabel?(port: Port, settings: NodeSettings<T>): string;
  notes?(settings: NodeSettings<T>, context: FormContext): StepNote[];
  /** Settings to edit. Omitted for steps without any. */
  Form?: ComponentType<FormProps<T>>;
};

export type Registry = { [T in NodeType]: NodeEntry<T> };
export type { WorkflowIssue };
