import { defineSchema, defineTable } from 'convex/server';
import { authTables } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import {
  action, capture, changeMade, claimFields, claimState, collectorReport, feedbackReason, folderStatus, githubInstallation, integrationProvider, legacyClaim, slackAccountConnection, pendingChange, provider, runStatus, sentryConnection,
  preferences, settings, workflowDefinition, workflowEvent, workspaceId,
} from './validators';

export default defineSchema({
  ...authTables,
  workspaces: defineTable({ userId: v.string(), name: v.string(), nameKey: v.string(), logo: v.optional(v.string()) })
    .index('by_user_name', ['userId', 'nameKey']),
  // Saved views: an inbox page and its filters (a query string) under a name, per person and workspace.
  views: defineTable({ userId: v.string(), workspaceId, name: v.string(), path: v.union(v.literal('inbox'), v.literal('all')), query: v.string(), at: v.number() })
    .index('by_user_workspace', ['userId', 'workspaceId']),
  // A person's preferences: date and time formats, start page, shortcuts. One row, shared by all their workspaces.
  // `name`: the name the person chose in Reno, which a GitHub sign-in doesn't overwrite as it does the user's own.
  preferences: defineTable({ userId: v.string(), ...preferences, name: v.optional(v.string()) }).index('by_user', ['userId']),
  workspace: defineTable({ userId: v.string(), workspaceId, settings, personalName: v.optional(v.string()), personalLogo: v.optional(v.string()) })
    .index('by_user_workspace', ['userId', 'workspaceId']),
  machines: defineTable({
    userId: v.string(), label: v.string(), tokenHash: v.string(), createdAt: v.number(),
    lastSeenAt: v.optional(v.number()), revokedAt: v.optional(v.number()),
    folderRouting: v.optional(v.boolean()), folderRevision: v.optional(v.number()), folderRemovedAt: v.optional(v.number()),
    // What the device's collector last reported: its version and the agents it set up. Older collectors don't report.
    collector: v.optional(collectorReport),
  })
    .index('by_user', ['userId']).index('by_token', ['tokenHash']),
  folderLinks: defineTable({
    userId: v.string(), workspaceId, machineId: v.id('machines'), path: v.string(), pathKey: v.string(),
    status: folderStatus, createdAt: v.number(), checkedAt: v.optional(v.number()),
  }).index('by_user_workspace', ['userId', 'workspaceId']).index('by_machine_path', ['machineId', 'pathKey']),
  // A GitHub App install in progress: who started it, for which workspace, and the sign-in that proves it.
  githubIntents: defineTable({
    userId: v.string(), workspaceId, expiresAt: v.number(), installationId: v.optional(v.number()),
    stateHash: v.optional(v.string()), verifier: v.optional(v.string()),
  }).index('by_user', ['userId']).index('by_state', ['stateHash']),
  pairCodes: defineTable({ userId: v.string(), codeHash: v.string(), expiresAt: v.number() })
    .index('by_hash', ['codeHash']).index('by_user', ['userId']),
  integrations: defineTable({
    userId: v.string(), workspaceId, provider: integrationProvider, encryptedToken: v.string(), project: v.optional(v.string()),
    // Email: the address workflow emails come from.
    sender: v.optional(v.string()),
    slackAccount: v.optional(slackAccountConnection),
    team: v.optional(v.string()), sentry: v.optional(sentryConnection), lastSyncAt: v.optional(v.number()), error: v.optional(v.string()),
    // Set when GitHub is connected through the Reno GitHub App; encryptedToken then holds a marker, not a token.
    githubApp: v.optional(v.object({ installations: v.array(githubInstallation) })),
    // Shown when a personal token can do more than Reno needs.
    warning: v.optional(v.string()),
  }).index('by_user_workspace_provider', ['userId', 'workspaceId', 'provider']).index('by_sync', ['lastSyncAt']),
  sessions: defineTable({
    userId: v.string(), workspaceId, id: v.string(), machineId: v.optional(v.id('machines')), repo: v.optional(v.string()),
    branch: v.optional(v.string()), folder: v.optional(v.string()), startedAt: v.number(), endedAt: v.optional(v.number()),
  }).index('by_user_workspace_start', ['userId', 'workspaceId', 'startedAt']).index('by_user_id', ['userId', 'id']).index('by_started', ['startedAt']),
  events: defineTable({ userId: v.string(), workspaceId, id: v.string(), capture, processed: v.boolean() })
    .index('by_user_id', ['userId', 'id']).index('by_user_workspace', ['userId', 'workspaceId']).index('by_at', ['capture.at']),
  actions: defineTable({ userId: v.string(), workspaceId, ...action.fields,
    commentEditLease: v.optional(v.object({ id: v.string(), until: v.number() })),
    // One Undo at a time: held while an Undo (yours or a workflow's) reads and deletes, so two can't run at once.
    undoLease: v.optional(v.object({ id: v.string(), until: v.number() })),
    // When Reno next looks at a message the agent sent for changes made outside it (+1 h, +6 h, +24 h after capture,
    // only while the item is in Needs attention). Unset once there's nothing left to look at. See inbox/lib/live.ts.
    liveWatch: v.optional(v.number()),
  })
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at']).index('by_user_session', ['userId', 'sessionId'])
    .index('by_user_workspace_reviewed_at', ['userId', 'workspaceId', 'reviewed', 'at'])
    .index('by_user_workspace_app_at', ['userId', 'workspaceId', 'app', 'at'])
    .index('by_user_workspace_session_at', ['userId', 'workspaceId', 'sessionId', 'at'])
    .index('by_user_workspace_comment', ['userId', 'workspaceId', 'app', 'refs.commentId'])
    .index('by_user_workspace_message', ['userId', 'workspaceId', 'app', 'refs.channel', 'refs.messageId'])
    .index('by_user_id', ['userId', 'id']).index('by_at', ['at']).index('by_live_watch', ['liveWatch']),
  // Retired claims feature, unchanged so existing rows stay valid until retention removes them. New claims use `statements`.
  claims: defineTable({ userId: v.string(), workspaceId, ...legacyClaim.fields, rechecks: v.optional(v.array(v.id('_scheduled_functions'))) })
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at']).index('by_user_session', ['userId', 'sessionId'])
    .index('by_user_id', ['userId', 'id']).index('by_user_type', ['userId', 'type']).index('by_at', ['at']),
  // Claim checks: one row per statement the agent made. See docs/claims.md.
  statements: defineTable({ userId: v.string(), workspaceId, ...claimFields })
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at'])
    .index('by_user_action_archive', ['userId', 'actionId', 'archivedAt'])
    .index('by_user_id', ['userId', 'id']).index('by_user_share', ['userId', 'shareKey']).index('by_at', ['at']),
  // "Was Reno right?" on claims that didn't match: how Reno measures its own accuracy. No message text, quote or names.
  // Retention doesn't remove these (no `by_at` index): the answers outlive the 14-day activity window on purpose.
  claimFeedback: defineTable({
    userId: v.string(), workspaceId, actionId: v.string(), statementId: v.string(), shareKey: v.string(),
    // The check that didn't match ('pr.merged'), the verdict rated, and how long after the message Reno first looked.
    check: v.string(), verdict: claimState, lagMs: v.number(),
    right: v.boolean(), reason: v.optional(feedbackReason), at: v.number(),
  }).index('by_user_statement', ['userId', 'statementId']).index('by_user_action', ['userId', 'actionId'])
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at']),
  // AI calls and tokens per person, workspace and month (UTC). Rows from before workspaces were counted have none.
  aiUsage: defineTable({ userId: v.string(), workspaceId, month: v.string(), calls: v.number(), inputTokens: v.number(), outputTokens: v.number() })
    .index('by_user_month', ['userId', 'month']),
  deliveries: defineTable({ provider, id: v.string(), at: v.number() })
    .index('by_provider_id', ['provider', 'id']).index('by_at', ['at']),
  // Messages Reno sent, once per key. A thread Reno started about an item (`thread:<item>:<destination>`) also names the
  // item (`actionId`), so a follow-up finds every thread about it.
  notifications: defineTable({
    userId: v.string(), key: v.string(), at: v.number(), target: v.optional(v.string()), channel: v.optional(v.string()), ts: v.optional(v.string()),
    actionId: v.optional(v.string()),
  })
    .index('by_user_key', ['userId', 'key']).index('by_user_action', ['userId', 'actionId']).index('by_at', ['at']),
  // What Reno does when something happens. See docs/workflows-plan.md.
  workflows: defineTable({
    userId: v.string(), workspaceId, name: v.string(), enabled: v.boolean(),
    // The trigger node's type ('' without one), so an event finds its workflows through an index.
    trigger: v.string(),
    definition: workflowDefinition,
    // Increases on every save, so two editors can't overwrite each other unknowingly.
    revision: v.number(),
    template: v.optional(v.string()),
    createdAt: v.number(), updatedAt: v.number(),
    // Schedule triggers: the next run and the job that starts it.
    schedule: v.optional(v.object({ at: v.number(), job: v.id('_scheduled_functions') })),
    lastRun: v.optional(v.object({ at: v.number(), status: runStatus })),
  }).index('by_user_workspace', ['userId', 'workspaceId', 'createdAt'])
    .index('by_user_workspace_trigger', ['userId', 'workspaceId', 'enabled', 'trigger']),
  // One run of a workflow for one event. It keeps the definition it started with: editing the workflow while a run
  // waits must not change that run. Step history lives in the workflow component (engineId).
  // The AI workflow builder (workflows/builder.ts): one conversation per workflow, the draft it's building, and the
  // editor's workflow when the conversation's current draft began (`base`), to catch edits made meanwhile.
  workflowBuilds: defineTable({
    userId: v.string(), workspaceId, workflowId: v.id('workflows'), threadId: v.string(),
    status: v.union(v.literal('idle'), v.literal('building'), v.literal('ready'), v.literal('failed')),
    draft: v.optional(workflowDefinition), base: v.optional(workflowDefinition), name: v.optional(v.string()),
    error: v.optional(v.string()),
    // Each message starts a generation. Edits from an older one (stopped, or replaced) are refused.
    generation: v.number(), updatedAt: v.number(),
    // A workflow keeps several chats: the open one has no `closedAt`; the others are in its history, titled by their first message.
    title: v.optional(v.string()), closedAt: v.optional(v.number()),
  }).index('by_workflow_closed', ['workflowId', 'closedAt']).index('by_workflow_updated', ['workflowId', 'updatedAt'])
    .index('by_thread', ['threadId']).index('by_user', ['userId']),
  // "Only once per…": when a step last let a run go ahead, per what counts as the same (a repository, an app, an item).
  workflowMarks: defineTable({ userId: v.string(), workspaceId, workflowId: v.id('workflows'), nodeId: v.string(), key: v.string(), at: v.number() })
    .index('by_workflow_node_key', ['workflowId', 'nodeId', 'key']).index('by_at', ['at'])
    .index('by_user', ['userId']),
  workflowRuns: defineTable({
    userId: v.string(), workspaceId, workflowId: v.id('workflows'), workflowName: v.string(),
    event: workflowEvent, eventKey: v.string(),
    subject: v.object({ title: v.string(), actionId: v.optional(v.string()), sessionId: v.optional(v.string()) }),
    definition: workflowDefinition, engineId: v.optional(v.string()),
    status: runStatus, at: v.number(), finishedAt: v.optional(v.number()), note: v.optional(v.string()),
    // What the run is waiting on you for: changes in their cancel window and questions. Branches run side by side,
    // so there can be several.
    waiting: v.optional(v.array(pendingChange)),
    // While anything is waiting: the item it's about ('' when there is none), so cards and the Workflows page find it.
    pendingAction: v.optional(v.string()),
    changes: v.optional(v.array(changeMade)),
  }).index('by_workflow_event', ['workflowId', 'eventKey'])
    .index('by_workflow_at', ['workflowId', 'at'])
    .index('by_workflow_status', ['workflowId', 'status'])
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at'])
    .index('by_user_workspace_pending', ['userId', 'workspaceId', 'pendingAction'])
    .index('by_at', ['at']),
});
