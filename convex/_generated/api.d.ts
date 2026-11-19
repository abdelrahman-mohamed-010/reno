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
import type * as auth from "../auth.js";
import type * as capture_devices from "../capture/devices.js";
import type * as capture_folders from "../capture/folders.js";
import type * as capture_ingest from "../capture/ingest.js";
import type * as capture_lib_messageEdits from "../capture/lib/messageEdits.js";
import type * as claims_checking from "../claims/checking.js";
import type * as claims_lib_checks from "../claims/lib/checks.js";
import type * as claims_lib_queue from "../claims/lib/queue.js";
import type * as claims_lib_reader from "../claims/lib/reader.js";
import type * as claims_reading from "../claims/reading.js";
import type * as claims_review from "../claims/review.js";
import type * as crons from "../crons.js";
import type * as http from "../http.js";
import type * as inbox_commentEdits from "../inbox/commentEdits.js";
import type * as inbox_comments from "../inbox/comments.js";
import type * as inbox_items from "../inbox/items.js";
import type * as inbox_lib_commentSource from "../inbox/lib/commentSource.js";
import type * as inbox_lib_githubComments from "../inbox/lib/githubComments.js";
import type * as inbox_sessions from "../inbox/sessions.js";
import type * as inbox_undo from "../inbox/undo.js";
import type * as integrations_connections from "../integrations/connections.js";
import type * as integrations_githubApp from "../integrations/githubApp.js";
import type * as integrations_providers_github from "../integrations/providers/github.js";
import type * as integrations_providers_githubApp from "../integrations/providers/githubApp.js";
import type * as integrations_providers_http from "../integrations/providers/http.js";
import type * as integrations_providers_linear from "../integrations/providers/linear.js";
import type * as integrations_providers_registry from "../integrations/providers/registry.js";
import type * as integrations_providers_sentry from "../integrations/providers/sentry.js";
import type * as integrations_providers_slack from "../integrations/providers/slack.js";
import type * as integrations_providers_vercel from "../integrations/providers/vercel.js";
import type * as integrations_sentry from "../integrations/sentry.js";
import type * as integrations_slackDirectory from "../integrations/slackDirectory.js";
import type * as model_account from "../model/account.js";
import type * as model_actions from "../model/actions.js";
import type * as model_auth from "../model/auth.js";
import type * as model_crypto from "../model/crypto.js";
import type * as model_features from "../model/features.js";
import type * as model_search from "../model/search.js";
import type * as model_sessions from "../model/sessions.js";
import type * as model_settings from "../model/settings.js";
import type * as model_workspaces from "../model/workspaces.js";
import type * as notifications_delivery from "../notifications/delivery.js";
import type * as notifications_lib_channels from "../notifications/lib/channels.js";
import type * as notifications_lib_deliver from "../notifications/lib/deliver.js";
import type * as notifications_lib_links from "../notifications/lib/links.js";
import type * as system_config from "../system/config.js";
import type * as system_maintenance from "../system/maintenance.js";
import type * as validators from "../validators.js";
import type * as workspaces_manage from "../workspaces/manage.js";
import type * as workspaces_settings from "../workspaces/settings.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  "account/data": typeof account_data;
  auth: typeof auth;
  "capture/devices": typeof capture_devices;
  "capture/folders": typeof capture_folders;
  "capture/ingest": typeof capture_ingest;
  "capture/lib/messageEdits": typeof capture_lib_messageEdits;
  "claims/checking": typeof claims_checking;
  "claims/lib/checks": typeof claims_lib_checks;
  "claims/lib/queue": typeof claims_lib_queue;
  "claims/lib/reader": typeof claims_lib_reader;
  "claims/reading": typeof claims_reading;
  "claims/review": typeof claims_review;
  crons: typeof crons;
  http: typeof http;
  "inbox/commentEdits": typeof inbox_commentEdits;
  "inbox/comments": typeof inbox_comments;
  "inbox/items": typeof inbox_items;
  "inbox/lib/commentSource": typeof inbox_lib_commentSource;
  "inbox/lib/githubComments": typeof inbox_lib_githubComments;
  "inbox/sessions": typeof inbox_sessions;
  "inbox/undo": typeof inbox_undo;
  "integrations/connections": typeof integrations_connections;
  "integrations/githubApp": typeof integrations_githubApp;
  "integrations/providers/github": typeof integrations_providers_github;
  "integrations/providers/githubApp": typeof integrations_providers_githubApp;
  "integrations/providers/http": typeof integrations_providers_http;
  "integrations/providers/linear": typeof integrations_providers_linear;
  "integrations/providers/registry": typeof integrations_providers_registry;
  "integrations/providers/sentry": typeof integrations_providers_sentry;
  "integrations/providers/slack": typeof integrations_providers_slack;
  "integrations/providers/vercel": typeof integrations_providers_vercel;
  "integrations/sentry": typeof integrations_sentry;
  "integrations/slackDirectory": typeof integrations_slackDirectory;
  "model/account": typeof model_account;
  "model/actions": typeof model_actions;
  "model/auth": typeof model_auth;
  "model/crypto": typeof model_crypto;
  "model/features": typeof model_features;
  "model/search": typeof model_search;
  "model/sessions": typeof model_sessions;
  "model/settings": typeof model_settings;
  "model/workspaces": typeof model_workspaces;
  "notifications/delivery": typeof notifications_delivery;
  "notifications/lib/channels": typeof notifications_lib_channels;
  "notifications/lib/deliver": typeof notifications_lib_deliver;
  "notifications/lib/links": typeof notifications_lib_links;
  "system/config": typeof system_config;
  "system/maintenance": typeof system_maintenance;
  validators: typeof validators;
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
};
