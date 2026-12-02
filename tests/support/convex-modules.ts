// convex-test loads a Convex module the first time a test calls into it. Loading the whole backend that way takes a few
// seconds while the full suite runs in parallel, and it lands on a file's first test, which then times out. Loading them
// in `beforeAll` (with its own, longer timeout) keeps that cost out of every test's clock:
//
//   const modules = import.meta.glob('../convex/**/*.ts');
//   beforeAll(() => loadModules(modules), 60_000);
//
// convex.config.ts is left out: it declares components, which convex-test registers itself.
export const loadModules = (modules: Record<string, () => Promise<unknown>>) =>
  Promise.all(Object.entries(modules).flatMap(([path, load]) => path.endsWith('convex.config.ts') ? [] : [load()]));
