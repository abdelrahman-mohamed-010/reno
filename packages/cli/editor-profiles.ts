import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parse } from 'jsonc-parser';
import { z } from 'zod';

const editorSettings = z.object({
  'claudeCode.environmentVariables': z.array(z.object({ name: z.string(), value: z.string() })).optional(),
});

function editorConfigRoot(home: string) {
  switch (process.platform) {
    case 'win32': return process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
    case 'darwin': return join(home, 'Library', 'Application Support');
    default: return process.env.XDG_CONFIG_HOME ?? join(home, '.config');
  }
}

export function configuredClaudeProfiles() {
  const home = homedir();
  if (process.env.CLAUDE_CONFIG_DIR) return [join(resolve(process.env.CLAUDE_CONFIG_DIR), 'settings.json')];
  const profiles = new Set([join(home, '.claude', 'settings.json')]);
  const root = editorConfigRoot(home);
  for (const product of ['Cursor', 'Code', 'Code - Insiders', 'VSCodium']) {
    const settings = join(root, product, 'User', 'settings.json');
    if (!existsSync(settings)) continue;
    try {
      const parsed = editorSettings.safeParse(parse(readFileSync(settings, 'utf8')));
      if (!parsed.success) continue;
      const value = parsed.data['claudeCode.environmentVariables']?.find(({ name }) => name === 'CLAUDE_CONFIG_DIR')?.value;
      if (!value) continue;
      const path = value.trim()
        .replace(/^(?:~(?=[\\/])|\$\{userHome\}|\$\{env:(?:HOME|USERPROFILE)\}|%(?:USERPROFILE|HOME)%)/i, home);
      if (isAbsolute(path) && !/\$\{/.test(path)) profiles.add(join(resolve(path), 'settings.json'));
    } catch { /* The explicit CLAUDE_CONFIG_DIR is available if an editor's settings can't be read. */ }
  }
  return [...profiles];
}
