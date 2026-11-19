/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as account from "../account.js";
import type * as app from "../app.js";
import type * as auth from "../auth.js";
import type * as capture from "../capture.js";
import type * as claims from "../claims.js";
import type * as comments from "../comments.js";
import type * as connections from "../connections.js";
import type * as crons from "../crons.js";
import type * as devices from "../devices.js";
import type * as folders from "../folders.js";
import type * as githubApp from "../githubApp.js";
import type * as http from "../http.js";
import type * as inbox from "../inbox.js";
import type * as integrations_github from "../integrations/github.js";
import type * as integrations_githubApp from "../integrations/githubApp.js";
import type * as integrations_http from "../integrations/http.js";
import type * as integrations_linear from "../integrations/linear.js";
import type * as integrations_registry from "../integrations/registry.js";
import type * as integrations_sentry from "../integrations/sentry.js";
import type * as integrations_slack from "../integrations/slack.js";
import type * as integrations_vercel from "../integrations/vercel.js";
import type * as maintenance from "../maintenance.js";
import type * as model_account from "../model/account.js";
import type * as model_actions from "../model/actions.js";
import type * as model_auth from "../model/auth.js";
import type * as model_channels from "../model/channels.js";
import type * as model_claimChecks from "../model/claimChecks.js";
import type * as model_claimReader from "../model/claimReader.js";
import type * as model_claims from "../model/claims.js";
import type * as model_crypto from "../model/crypto.js";
import type * as model_features from "../model/features.js";
import type * as model_githubComments from "../model/githubComments.js";
import type * as model_notifications from "../model/notifications.js";
import type * as model_search from "../model/search.js";
import type * as model_sessions from "../model/sessions.js";
import type * as model_settings from "../model/settings.js";
import type * as model_workspaces from "../model/workspaces.js";
import type * as notifications from "../notifications.js";
import type * as pipeline from "../pipeline.js";
import type * as sentry from "../sentry.js";
import type * as sessions from "../sessions.js";
import type * as settings from "../settings.js";
import type * as slackDirectory from "../slackDirectory.js";
import type * as undo from "../undo.js";
import type * as validators from "../validators.js";
import type * as workspaces from "../workspaces.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  account: typeof account;
  app: typeof app;
  auth: typeof auth;
  capture: typeof capture;
  claims: typeof claims;
  comments: typeof comments;
  connections: typeof connections;
  crons: typeof crons;
  devices: typeof devices;
  folders: typeof folders;
  githubApp: typeof githubApp;
  http: typeof http;
  inbox: typeof inbox;
  "integrations/github": typeof integrations_github;
  "integrations/githubApp": typeof integrations_githubApp;
  "integrations/http": typeof integrations_http;
  "integrations/linear": typeof integrations_linear;
  "integrations/registry": typeof integrations_registry;
  "integrations/sentry": typeof integrations_sentry;
  "integrations/slack": typeof integrations_slack;
  "integrations/vercel": typeof integrations_vercel;
  maintenance: typeof maintenance;
  "model/account": typeof model_account;
  "model/actions": typeof model_actions;
  "model/auth": typeof model_auth;
  "model/channels": typeof model_channels;
  "model/claimChecks": typeof model_claimChecks;
  "model/claimReader": typeof model_claimReader;
  "model/claims": typeof model_claims;
  "model/crypto": typeof model_crypto;
  "model/features": typeof model_features;
  "model/githubComments": typeof model_githubComments;
  "model/notifications": typeof model_notifications;
  "model/search": typeof model_search;
  "model/sessions": typeof model_sessions;
  "model/settings": typeof model_settings;
  "model/workspaces": typeof model_workspaces;
  notifications: typeof notifications;
  pipeline: typeof pipeline;
  sentry: typeof sentry;
  sessions: typeof sessions;
  settings: typeof settings;
  slackDirectory: typeof slackDirectory;
  undo: typeof undo;
  validators: typeof validators;
  workspaces: typeof workspaces;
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
