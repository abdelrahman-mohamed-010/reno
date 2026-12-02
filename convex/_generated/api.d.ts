/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as account_data from "../account/data.js";
import type * as account_preferences from "../account/preferences.js";
import type * as account_profile from "../account/profile.js";
import type * as auth from "../auth.js";
import type * as capture_devices from "../capture/devices.js";
import type * as capture_folders from "../capture/folders.js";
import type * as capture_ingest from "../capture/ingest.js";
import type * as capture_lib_ingestLimit from "../capture/lib/ingestLimit.js";
import type * as capture_lib_messageEdits from "../capture/lib/messageEdits.js";
import type * as capture_lib_redone from "../capture/lib/redone.js";
import type * as capture_lib_repeats from "../capture/lib/repeats.js";
import type * as capture_linearReplies from "../capture/linearReplies.js";
import type * as capture_pullRequests from "../capture/pullRequests.js";
import type * as capture_reviewRequests from "../capture/reviewRequests.js";
import type * as claims_checking from "../claims/checking.js";
import type * as claims_feedback from "../claims/feedback.js";
import type * as claims_lib_checks from "../claims/lib/checks.js";
import type * as claims_lib_correction from "../claims/lib/correction.js";
import type * as claims_lib_queue from "../claims/lib/queue.js";
import type * as claims_lib_reader from "../claims/lib/reader.js";
import type * as claims_lib_recheck from "../claims/lib/recheck.js";
import type * as claims_reading from "../claims/reading.js";
import type * as claims_review from "../claims/review.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as inbox_cleanup from "../inbox/cleanup.js";
import type * as inbox_commentEdits from "../inbox/commentEdits.js";
import type * as inbox_comments from "../inbox/comments.js";
import type * as inbox_exports from "../inbox/exports.js";
import type * as inbox_items from "../inbox/items.js";
import type * as inbox_lib_commentSource from "../inbox/lib/commentSource.js";
import type * as inbox_lib_githubComments from "../inbox/lib/githubComments.js";
import type * as inbox_lib_listing from "../inbox/lib/listing.js";
import type * as inbox_lib_live from "../inbox/lib/live.js";
import type * as inbox_lib_undo from "../inbox/lib/undo.js";
import type * as inbox_linearIssue from "../inbox/linearIssue.js";
import type * as inbox_notes from "../inbox/notes.js";
import type * as inbox_pullRequest from "../inbox/pullRequest.js";
import type * as inbox_sessions from "../inbox/sessions.js";
import type * as inbox_snooze from "../inbox/snooze.js";
import type * as inbox_undo from "../inbox/undo.js";
import type * as inbox_views from "../inbox/views.js";
import type * as integrations_connections from "../integrations/connections.js";
import type * as integrations_githubApp from "../integrations/githubApp.js";
import type * as integrations_githubDirectory from "../integrations/githubDirectory.js";
import type * as integrations_providers_github from "../integrations/providers/github.js";
import type * as integrations_providers_githubApp from "../integrations/providers/githubApp.js";
import type * as integrations_providers_http from "../integrations/providers/http.js";
import type * as integrations_providers_linear from "../integrations/providers/linear.js";
import type * as integrations_providers_registry from "../integrations/providers/registry.js";
import type * as integrations_providers_resend from "../integrations/providers/resend.js";
import type * as integrations_providers_sentry from "../integrations/providers/sentry.js";
import type * as integrations_providers_slack from "../integrations/providers/slack.js";
import type * as integrations_providers_slackAccount from "../integrations/providers/slackAccount.js";
import type * as integrations_providers_vercel from "../integrations/providers/vercel.js";
import type * as integrations_sentry from "../integrations/sentry.js";
import type * as integrations_slackDirectory from "../integrations/slackDirectory.js";
import type * as model_account from "../model/account.js";
import type * as model_actions from "../model/actions.js";
import type * as model_ai from "../model/ai.js";
import type * as model_auth from "../model/auth.js";
import type * as model_crypto from "../model/crypto.js";
import type * as model_features from "../model/features.js";
import type * as model_preferences from "../model/preferences.js";
import type * as model_search from "../model/search.js";
import type * as model_sessions from "../model/sessions.js";
import type * as model_settings from "../model/settings.js";
import type * as model_snooze from "../model/snooze.js";
import type * as model_workspaces from "../model/workspaces.js";
import type * as notifications_delivery from "../notifications/delivery.js";
import type * as notifications_lib_channels from "../notifications/lib/channels.js";
import type * as notifications_lib_deliver from "../notifications/lib/deliver.js";
import type * as notifications_lib_links from "../notifications/lib/links.js";
import type * as notifications_lib_messages from "../notifications/lib/messages.js";
import type * as system_config from "../system/config.js";
import type * as system_maintenance from "../system/maintenance.js";
import type * as validators from "../validators.js";
import type * as workflows_builder from "../workflows/builder.js";
import type * as workflows_dispatch from "../workflows/dispatch.js";
import type * as workflows_engine from "../workflows/engine.js";
import type * as workflows_lib_dispatch from "../workflows/lib/dispatch.js";
import type * as workflows_lib_events from "../workflows/lib/events.js";
import type * as workflows_lib_history from "../workflows/lib/history.js";
import type * as workflows_lib_limits from "../workflows/lib/limits.js";
import type * as workflows_lib_migration from "../workflows/lib/migration.js";
import type * as workflows_lib_runner from "../workflows/lib/runner.js";
import type * as workflows_lib_runs from "../workflows/lib/runs.js";
import type * as workflows_lib_schedule from "../workflows/lib/schedule.js";
import type * as workflows_lib_steps_changes from "../workflows/lib/steps/changes.js";
import type * as workflows_lib_steps_context from "../workflows/lib/steps/context.js";
import type * as workflows_lib_steps_data from "../workflows/lib/steps/data.js";
import type * as workflows_lib_steps_database from "../workflows/lib/steps/database.js";
import type * as workflows_lib_steps_delivery from "../workflows/lib/steps/delivery.js";
import type * as workflows_lib_steps_evidence from "../workflows/lib/steps/evidence.js";
import type * as workflows_lib_steps_flow from "../workflows/lib/steps/flow.js";
import type * as workflows_lib_steps_outward from "../workflows/lib/steps/outward.js";
import type * as workflows_lib_steps_recheck from "../workflows/lib/steps/recheck.js";
import type * as workflows_lib_subject from "../workflows/lib/subject.js";
import type * as workflows_lib_workflow from "../workflows/lib/workflow.js";
import type * as workflows_manage from "../workflows/manage.js";
import type * as workflows_migration from "../workflows/migration.js";
import type * as workflows_runs from "../workflows/runs.js";
import type * as workflows_steps from "../workflows/steps.js";
import type * as workflows_test from "../workflows/test.js";
import type * as workspaces_manage from "../workspaces/manage.js";
import type * as workspaces_settings from "../workspaces/settings.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "account/data": typeof account_data;
  "account/preferences": typeof account_preferences;
  "account/profile": typeof account_profile;
  auth: typeof auth;
  "capture/devices": typeof capture_devices;
  "capture/folders": typeof capture_folders;
  "capture/ingest": typeof capture_ingest;
  "capture/lib/ingestLimit": typeof capture_lib_ingestLimit;
  "capture/lib/messageEdits": typeof capture_lib_messageEdits;
  "capture/lib/redone": typeof capture_lib_redone;
  "capture/lib/repeats": typeof capture_lib_repeats;
  "capture/linearReplies": typeof capture_linearReplies;
  "capture/pullRequests": typeof capture_pullRequests;
  "capture/reviewRequests": typeof capture_reviewRequests;
  "claims/checking": typeof claims_checking;
  "claims/feedback": typeof claims_feedback;
  "claims/lib/checks": typeof claims_lib_checks;
  "claims/lib/correction": typeof claims_lib_correction;
  "claims/lib/queue": typeof claims_lib_queue;
  "claims/lib/reader": typeof claims_lib_reader;
  "claims/lib/recheck": typeof claims_lib_recheck;
  "claims/reading": typeof claims_reading;
  "claims/review": typeof claims_review;
  crons: typeof crons;
  http: typeof http;
  "inbox/cleanup": typeof inbox_cleanup;
  "inbox/commentEdits": typeof inbox_commentEdits;
  "inbox/comments": typeof inbox_comments;
  "inbox/exports": typeof inbox_exports;
  "inbox/items": typeof inbox_items;
  "inbox/lib/commentSource": typeof inbox_lib_commentSource;
  "inbox/lib/githubComments": typeof inbox_lib_githubComments;
  "inbox/lib/listing": typeof inbox_lib_listing;
  "inbox/lib/live": typeof inbox_lib_live;
  "inbox/lib/undo": typeof inbox_lib_undo;
  "inbox/linearIssue": typeof inbox_linearIssue;
  "inbox/notes": typeof inbox_notes;
  "inbox/pullRequest": typeof inbox_pullRequest;
  "inbox/sessions": typeof inbox_sessions;
  "inbox/snooze": typeof inbox_snooze;
  "inbox/undo": typeof inbox_undo;
  "inbox/views": typeof inbox_views;
  "integrations/connections": typeof integrations_connections;
  "integrations/githubApp": typeof integrations_githubApp;
  "integrations/githubDirectory": typeof integrations_githubDirectory;
  "integrations/providers/github": typeof integrations_providers_github;
  "integrations/providers/githubApp": typeof integrations_providers_githubApp;
  "integrations/providers/http": typeof integrations_providers_http;
  "integrations/providers/linear": typeof integrations_providers_linear;
  "integrations/providers/registry": typeof integrations_providers_registry;
  "integrations/providers/resend": typeof integrations_providers_resend;
  "integrations/providers/sentry": typeof integrations_providers_sentry;
  "integrations/providers/slack": typeof integrations_providers_slack;
  "integrations/providers/slackAccount": typeof integrations_providers_slackAccount;
  "integrations/providers/vercel": typeof integrations_providers_vercel;
  "integrations/sentry": typeof integrations_sentry;
  "integrations/slackDirectory": typeof integrations_slackDirectory;
  "model/account": typeof model_account;
  "model/actions": typeof model_actions;
  "model/ai": typeof model_ai;
  "model/auth": typeof model_auth;
  "model/crypto": typeof model_crypto;
  "model/features": typeof model_features;
  "model/preferences": typeof model_preferences;
  "model/search": typeof model_search;
  "model/sessions": typeof model_sessions;
  "model/settings": typeof model_settings;
  "model/snooze": typeof model_snooze;
  "model/workspaces": typeof model_workspaces;
  "notifications/delivery": typeof notifications_delivery;
  "notifications/lib/channels": typeof notifications_lib_channels;
  "notifications/lib/deliver": typeof notifications_lib_deliver;
  "notifications/lib/links": typeof notifications_lib_links;
  "notifications/lib/messages": typeof notifications_lib_messages;
  "system/config": typeof system_config;
  "system/maintenance": typeof system_maintenance;
  validators: typeof validators;
  "workflows/builder": typeof workflows_builder;
  "workflows/dispatch": typeof workflows_dispatch;
  "workflows/engine": typeof workflows_engine;
  "workflows/lib/dispatch": typeof workflows_lib_dispatch;
  "workflows/lib/events": typeof workflows_lib_events;
  "workflows/lib/history": typeof workflows_lib_history;
  "workflows/lib/limits": typeof workflows_lib_limits;
  "workflows/lib/migration": typeof workflows_lib_migration;
  "workflows/lib/runner": typeof workflows_lib_runner;
  "workflows/lib/runs": typeof workflows_lib_runs;
  "workflows/lib/schedule": typeof workflows_lib_schedule;
  "workflows/lib/steps/changes": typeof workflows_lib_steps_changes;
  "workflows/lib/steps/context": typeof workflows_lib_steps_context;
  "workflows/lib/steps/data": typeof workflows_lib_steps_data;
  "workflows/lib/steps/database": typeof workflows_lib_steps_database;
  "workflows/lib/steps/delivery": typeof workflows_lib_steps_delivery;
  "workflows/lib/steps/evidence": typeof workflows_lib_steps_evidence;
  "workflows/lib/steps/flow": typeof workflows_lib_steps_flow;
  "workflows/lib/steps/outward": typeof workflows_lib_steps_outward;
  "workflows/lib/steps/recheck": typeof workflows_lib_steps_recheck;
  "workflows/lib/subject": typeof workflows_lib_subject;
  "workflows/lib/workflow": typeof workflows_lib_workflow;
  "workflows/manage": typeof workflows_manage;
  "workflows/migration": typeof workflows_migration;
  "workflows/runs": typeof workflows_runs;
  "workflows/steps": typeof workflows_steps;
  "workflows/test": typeof workflows_test;
  "workspaces/manage": typeof workspaces_manage;
  "workspaces/settings": typeof workspaces_settings;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  actionRetrier: import("@convex-dev/action-retrier/_generated/component.js").ComponentApi<"actionRetrier">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
  claimChecks: import("@convex-dev/workpool/_generated/component.js").ComponentApi<"claimChecks">;
  workflow: import("@convex-dev/workflow/_generated/component.js").ComponentApi<"workflow">;
  agent: import("@convex-dev/agent/_generated/component.js").ComponentApi<"agent">;
};
