// Registers the workflow component for convex-test.
//
// The workflow engine hides `process` from a workflow's handler while it runs, so the handler stays deterministic.
// Convex runs every function in its own isolate. convex-test runs them in one global scope and scopes such changes to
// the handler's async context, which includes the component calls the handler makes. When one of those loads a module
// for the first time, Vitest's module loader reads `process.platform` and fails. So in tests `process` stays put:
// non-configurable (convex-test leaves those alone) with a setter that ignores writes. Nothing in Reno reads `process`
// in a workflow handler, so this hides no real behavior.
import workflow from '@convex-dev/workflow/test';
import type { TestConvex } from 'convex-test';
import type { GenericSchema, SchemaDefinition } from 'convex/server';

const current = Object.getOwnPropertyDescriptor(globalThis, 'process');
if (current?.configurable !== false) {
  const real = globalThis.process;
  Object.defineProperty(globalThis, 'process', { configurable: false, enumerable: false, get: () => real, set: () => undefined });
}

export function registerWorkflow<Schema extends SchemaDefinition<GenericSchema, boolean>>(t: TestConvex<Schema>) {
  return workflow.register(t);
}
