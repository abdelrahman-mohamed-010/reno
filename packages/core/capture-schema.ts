import { z } from 'zod';
import { markedAgents } from './agents';
import { databases } from './database';
import { operationKinds, operationServices } from './operations';
import { secretTypes } from './secrets';

export const contentLimit = 20_000;
/**
 * The largest request body `/ingest` takes, in characters. It leaves room for the longest content once JSON escapes
 * its quotes and line breaks. The collector shortens the text when a server refuses a body as too large.
 */
export const ingestLimit = 64_000;

export const refsSchema = z.object({
  repo: z.string().max(160).optional(), pr: z.number().int().positive().optional(),
  commit: z.string().regex(/^[a-f0-9]{7,40}$/i).optional(),
  issue: z.string().max(80).optional(), channel: z.string().max(100).optional(),
  messageId: z.string().max(40).optional(), threadId: z.string().max(40).optional(),
  commentId: z.string().max(40).optional(), author: z.string().max(100).optional(),
  project: z.string().max(100).optional(), deploymentId: z.string().max(100).optional(),
  url: z.string().url().max(1000).optional(), review: z.string().url().max(1000).optional(),
  commentEdited: z.boolean().optional(),
  sentryOrganization: z.string().max(63).optional(), sentryResolution: z.boolean().optional(), created: z.boolean().optional(),
  branch: z.string().max(160).optional(), parentId: z.string().max(80).optional(), reviewers: z.array(z.string().max(100)).max(10).optional(),
  // A database write: which database, where, and what changed.
  database: z.enum(databases).optional(), target: z.string().max(200).optional(), environment: z.enum(['production', 'staging']).optional(),
  destructive: z.boolean().optional(), change: z.string().max(200).optional(),
  // A money or production change (operations.ts): the service and what it risks. `change`, `target` and `destructive` as above.
  service: z.enum(operationServices).optional(), operation: z.enum(operationKinds).optional(),
});
export type Refs = z.infer<typeof refsSchema>;
export const captureSchema = z.object({
  id: z.string().min(1).max(180), sessionId: z.string().min(1).max(180),
  // 'report' came from a short-lived collector build. It is accepted and dropped, like 'stop'.
  kind: z.enum(['start', 'tool', 'stop', 'report', 'end']), at: z.number().int().positive(),
  tool: z.string().max(180).optional(), command: z.string().max(250).optional(),
  repo: z.string().max(160).optional(), branch: z.string().max(160).optional(), folder: z.string().max(120).optional(),
  result: z.enum(['ok', 'error']).optional(), content: z.string().max(contentLimit).optional(),
  // The call failed, but a command after this write may be what failed: Reno can't tell (write-checks.ts).
  resultUnsure: z.boolean().optional(),
  destination: z.string().max(180).optional(), error: z.string().max(500).optional(),
  refs: refsSchema.default({}),
  // Which agent acted. Absent means Claude Code.
  agent: z.enum(markedAgents).optional(),
  // Kinds of key in what the agent sent to people, found before redaction (secrets.ts). Never the key itself.
  secretTypes: z.array(z.enum(secretTypes)).max(secretTypes.length).optional(),
});
export type Capture = z.infer<typeof captureSchema>;
