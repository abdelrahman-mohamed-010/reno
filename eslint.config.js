import js from '@eslint/js';
import ts from 'typescript-eslint';
import hooks from 'eslint-plugin-react-hooks';
import convexPlugin from '@convex-dev/eslint-plugin';

export default ts.config(
  { ignores: ['**/dist/**', 'convex/_generated/**', '.reno/**', '.convex/**', 'storybook-static/**', 'apps/site/.astro/**'] },
  { files: ['**/*.ts', '**/*.tsx'], extends: [js.configs.recommended, ...ts.configs.recommended] },
  { files: ['**/*.tsx'], plugins: { 'react-hooks': hooks }, rules: hooks.configs.recommended.rules },
  // toAction strips storage fields by destructuring them away.
  { files: ['convex/model/actions.ts'], rules: { '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }] } },
  // The backend follows Convex's own rules (docs.convex.dev/eslint), with type information so promises are always awaited.
  ...convexPlugin.configs.recommended,
  {
    files: ['convex/**/*.ts'],
    languageOptions: { parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname } },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    files: ['apps/web/**/*.tsx'],
    rules: {
      'no-restricted-syntax': ['error',
        { selector: 'JSXOpeningElement[name.name=/^(form|select|input|textarea|details|button|label)$/]', message: 'Compose forms and controls from @reno/ui.' },
        { selector: 'JSXOpeningElement[name.name="img"]', message: 'Use @reno/ui Avatar or Logo for identity and provider imagery.' },
        { selector: 'JSXAttribute[name.name="style"]', message: 'Use a class and design tokens.' },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          { name: 'radix-ui', message: 'Use the Radix-backed primitives in @reno/ui.' },
          { name: 'cmdk', message: 'Use CommandMenu from @reno/ui.' },
          { name: 'react-hotkeys-hook', message: 'Register keys with useCommands from @/lib/commands.' },
        ],
        patterns: [{ group: ['@/features/*/**'], message: 'Import through the feature entry point.' }],
      }],
    },
  },
  {
    files: ['apps/web/src/**/components/*.tsx', 'apps/web/src/components/*.tsx'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          { name: 'radix-ui', message: 'Use the Radix-backed primitives in @reno/ui.' },
          { name: 'cmdk', message: 'Use CommandMenu from @reno/ui.' },
          { name: 'react-hotkeys-hook', message: 'Register keys with useCommands from @/lib/commands.' },
          { name: 'react', importNames: ['useState', 'useEffect', 'useReducer', 'useTransition', 'useActionState', 'useLayoutEffect'], message: 'Keep interaction and effect logic in a hook.' },
          { name: 'convex/react', message: 'Keep Convex data access in a feature hook.' },
          { name: '@tanstack/react-query', importNames: ['useQuery', 'useInfiniteQuery', 'useMutation'], message: 'Keep requests in a feature hook.' },
        ],
        patterns: [{ group: ['@/features/*/**'], message: 'Import through the feature entry point.' }],
      }],
    },
  },
  // The one place keys are bound.
  { files: ['apps/web/src/lib/commands.ts'], rules: { 'no-restricted-imports': 'off' } },
);
