import { realpathSync, statSync } from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import type { FolderCheck, FolderRoute } from '../core/folders';

function directoryPath(path: string) {
  if (!isAbsolute(path)) return;
  try {
    const directory = realpathSync.native(path);
    if (statSync(directory).isDirectory()) return directory;
  } catch { /* The directory may be offline or have moved. */ }
}

type LocalFolder = { route: FolderRoute; directory: string; blocked?: boolean };

function pathKey(path: string) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

export function inspectFolders(routes: FolderRoute[]) {
  const checks: FolderCheck[] = [];
  const byDirectory = new Map<string, LocalFolder[]>();
  for (const route of routes) {
    const directory = directoryPath(route.path);
    if (!directory) {
      checks.push({ id: route.id, status: 'missing' });
      continue;
    }
    const key = pathKey(directory);
    const matches = byDirectory.get(key) ?? [];
    matches.push({ route, directory });
    byDirectory.set(key, matches);
  }
  const folders: LocalFolder[] = [];
  for (const matches of byDirectory.values()) {
    for (const { route } of matches) checks.push({ id: route.id, status: matches.length > 1 ? 'conflict' : 'linked' });
    folders.push({ ...matches[0], blocked: matches.length > 1 });
  }
  folders.sort((left, right) => right.directory.length - left.directory.length);
  return { checks, folders };
}

export function resolveFolder(folders: LocalFolder[], cwd: string | undefined, at: number) {
  const directory = cwd && directoryPath(cwd);
  if (!directory) return;
  // The most specific linked directory owns its subtree, including older queued events.
  const match = folders.find((folder) => {
    const remainder = relative(folder.directory, directory);
    return remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder);
  });
  return match && !match.blocked && at >= match.route.createdAt ? match.route.id : undefined;
}
