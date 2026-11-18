import type { Provider } from './index';

const shellWrites: [RegExp, Provider, string, string][] = [
  [/^gh\s+pr\s+merge\b/i, 'github', 'pr_merge', 'Merged a pull request'],
  [/^gh\s+pr\s+create\b/i, 'github', 'pr_open', 'Opened a pull request'],
  [/^gh\s+pr\s+edit\b/i, 'github', 'pr_edit', 'Edited a pull request'],
  [/^gh\s+pr\s+close\b/i, 'github', 'pr_close', 'Closed a pull request'],
  [/^gh\s+pr\s+comment\b/i, 'github', 'comment', 'Commented on a pull request'],
  [/^gh\s+issue\s+comment\b/i, 'github', 'comment', 'Commented on an issue'],
  [/^git\s+push\b/i, 'github', 'push', 'Pushed to GitHub'],
  [/^(?:(?:npx|pnpm\s+dlx|bunx)\s+)?vercel(?:\s+deploy\b|\s+(?:--prod|--yes)\b|$)/i, 'vercel', 'deploy', 'Started a deployment'],
  [/^vercel\s+(?:promote|rollback)\b/i, 'vercel', 'deploy', 'Changed a production deployment'],
];

function* statements(input: string, powershell: boolean) {
  let start = 0;
  let quote = '';
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    const next = input[index + 1];
    const escape = powershell ? '`' : '\\';
    if (char === escape && quote !== "'") { index += 1; continue; }
    if (quote) {
      if (char === quote) {
        if (powershell && char === next) index += 1;
        else quote = '';
      }
      continue;
    }
    if (char === "'" || char === '"' || !powershell && char === '`') { quote = char; continue; }
    if (char === '#' && (index === start || /\s/.test(input[index - 1]))) {
      yield input.slice(start, index).trim();
      const end = input.indexOf('\n', index);
      if (end === -1) return;
      index = end;
      start = end + 1;
      continue;
    }
    if (char === ';' || char === '\n' || char === '|' || char === '&' && next === '&') {
      yield input.slice(start, index).trim();
      if (char === next && (char === '|' || char === '&')) index += 1;
      start = index + 1;
    }
  }
  yield input.slice(start).trim();
}

export function shellWrite(input: string, tool: string) {
  for (const source of statements(input, tool.toLowerCase() === 'powershell')) {
    for (const [pattern, app, type, title] of shellWrites) {
      const matched = source.match(pattern)?.[0];
      if (!matched) continue;
      const command = matched.toLowerCase().replace(/\s+/g, ' ');
      if (type === 'comment') {
        const args = source.match(/'(?:[^']|'')*'|"(?:[^"\\]|\\.)*"|[^\s"']+/g) ?? [];
        const flags = args.filter((arg, index) => !['--body', '-b', '--body-file', '-F'].includes(args[index - 1]));
        if (flags.includes('--delete-last')) return { app, type: 'comment_delete', title, source, command: `${command} --delete-last` };
        if (flags.includes('--edit-last')) return { app, type: 'comment_edit', title, source, command: `${command} --edit-last` };
      }
      if (type === 'push' && /(?:--delete\b|\s:[\w/])/.test(source)) {
        return { app, type: 'branch_delete', title: 'Deleted a remote branch', source, command: `${command} --delete` };
      }
      if (type === 'push' && /(?:--force(?:-with-lease)?\b|\s-f\b|\s\+[\w/])/.test(source)) {
        return { app, type: 'force_push', title: 'Force-pushed a branch', source, command: `${command} --force` };
      }
      return { app, type, title, source, command };
    }
  }
}
