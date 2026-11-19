/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as ai from "../ai.js";
import type * as auth from "../auth.js";
import type * as capture from "../capture.js";
import type * as checks from "../checks.js";
import type * as claims from "../claims.js";
import type * as crons from "../crons.js";
import type * as folders from "../folders.js";
import type * as githubApp from "../githubApp.js";
import type * as http from "../http.js";
import type * as integrations_github from "../integrations/github.js";
import type * as integrations_http from "../integrations/http.js";
import type * as integrations_linear from "../integrations/linear.js";
import type * as integrations_sentry from "../integrations/sentry.js";
import type * as integrations_slack from "../integrations/slack.js";
import type * as integrations_vercel from "../integrations/vercel.js";
import type * as lib from "../lib.js";
import type * as locate from "../locate.js";
import type * as pipeline from "../pipeline.js";
import type * as sentry from "../sentry.js";
import type * as sources from "../sources.js";
import type * as undo from "../undo.js";
import type * as validators from "../validators.js";
import type * as workspace from "../workspace.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  ai: typeof ai;
  auth: typeof auth;
  capture: typeof capture;
  checks: typeof checks;
  claims: typeof claims;
  crons: typeof crons;
  folders: typeof folders;
  githubApp: typeof githubApp;
  http: typeof http;
  "integrations/github": typeof integrations_github;
  "integrations/http": typeof integrations_http;
  "integrations/linear": typeof integrations_linear;
  "integrations/sentry": typeof integrations_sentry;
  "integrations/slack": typeof integrations_slack;
  "integrations/vercel": typeof integrations_vercel;
  lib: typeof lib;
  locate: typeof locate;
  pipeline: typeof pipeline;
  sentry: typeof sentry;
  sources: typeof sources;
  undo: typeof undo;
  validators: typeof validators;
  workspace: typeof workspace;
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
