import { defineSchema, defineTable } from 'convex/server';
import { authTables } from '@convex-dev/auth/server';
import { v } from 'convex/values';
import { action, capture, claimFields, folderStatus, githubInstallation, legacyClaim, provider, sentryConnection, settings, workspaceId } from './validators';

export default defineSchema({
  ...authTables,
  workspaces: defineTable({ userId: v.string(), name: v.string(), nameKey: v.string(), logo: v.optional(v.string()) })
    .index('by_user_name', ['userId', 'nameKey']),
  workspace: defineTable({ userId: v.string(), workspaceId, settings, personalName: v.optional(v.string()), personalLogo: v.optional(v.string()) })
    .index('by_user_workspace', ['userId', 'workspaceId']),
  machines: defineTable({
    userId: v.string(), label: v.string(), tokenHash: v.string(), createdAt: v.number(),
    lastSeenAt: v.optional(v.number()), revokedAt: v.optional(v.number()),
    folderRouting: v.optional(v.boolean()), folderRevision: v.optional(v.number()), folderRemovedAt: v.optional(v.number()),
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
    userId: v.string(), workspaceId, provider, encryptedToken: v.string(), project: v.optional(v.string()),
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
    .index('by_user_id', ['userId', 'id']).index('by_at', ['capture.at']),
  actions: defineTable({ userId: v.string(), workspaceId, ...action.fields,
    commentEditLease: v.optional(v.object({ id: v.string(), until: v.number() })),
  })
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at']).index('by_user_session', ['userId', 'sessionId'])
    .index('by_user_workspace_reviewed_at', ['userId', 'workspaceId', 'reviewed', 'at'])
    .index('by_user_workspace_app_at', ['userId', 'workspaceId', 'app', 'at'])
    .index('by_user_workspace_session_at', ['userId', 'workspaceId', 'sessionId', 'at'])
    .index('by_user_workspace_comment', ['userId', 'workspaceId', 'app', 'refs.commentId'])
    .index('by_user_workspace_message', ['userId', 'workspaceId', 'app', 'refs.channel', 'refs.messageId'])
    .index('by_user_id', ['userId', 'id']).index('by_at', ['at']),
  // Retired claims feature, unchanged so existing rows stay valid until retention removes them. New claims use `statements`.
  claims: defineTable({ userId: v.string(), workspaceId, ...legacyClaim.fields, rechecks: v.optional(v.array(v.id('_scheduled_functions'))) })
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at']).index('by_user_session', ['userId', 'sessionId'])
    .index('by_user_id', ['userId', 'id']).index('by_user_type', ['userId', 'type']).index('by_at', ['at']),
  // Claim checks: one row per statement the agent made. See docs/claims.md.
  statements: defineTable({ userId: v.string(), workspaceId, ...claimFields })
    .index('by_user_workspace_at', ['userId', 'workspaceId', 'at'])
    .index('by_user_action_archive', ['userId', 'actionId', 'archivedAt'])
    .index('by_user_id', ['userId', 'id']).index('by_user_share', ['userId', 'shareKey']).index('by_at', ['at']),
  aiUsage: defineTable({ userId: v.string(), month: v.string(), calls: v.number(), inputTokens: v.number(), outputTokens: v.number() })
    .index('by_user_month', ['userId', 'month']),
  deliveries: defineTable({ provider, id: v.string(), at: v.number() })
    .index('by_provider_id', ['provider', 'id']).index('by_at', ['at']),
  notifications: defineTable({ userId: v.string(), key: v.string(), at: v.number(), target: v.optional(v.string()), channel: v.optional(v.string()), ts: v.optional(v.string()) })
    .index('by_user_key', ['userId', 'key']).index('by_at', ['at']),
});
