import { mkdtempSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { inspectFolders, resolveFolder } from '../packages/cli/folder-routing';
import { normalizeFolderPath, type FolderRoute } from '../packages/core/folders';

it('normalizes Windows Explorer paths and preserves POSIX path case', () => {
  expect(normalizeFolderPath(' "C:/Example Area/./Nested/" ')).toEqual({
    path: 'C:\\Example Area\\Nested', pathKey: 'c:\\example area\\nested',
  });
  expect(normalizeFolderPath('/Example/Nested/')).toEqual({ path: '/Example/Nested', pathKey: '/Example/Nested' });
  for (const path of ['Example/Sub', 'C:relative', '//server/share', 'C:/bad|input', '/Example/../Other']) {
    expect(normalizeFolderPath(path)).toBeUndefined();
  }
});

it('uses the deepest directory, rejects escapes and old events, and blocks conflicting aliases', () => {
  const temp = resolve(tmpdir());
  const root = mkdtempSync(join(temp, 'reno-route-'));
  try {
    const parent = join(root, 'Projects');
    const child = join(parent, 'Nested');
    const similar = join(root, 'Projects-other');
    const escape = join(parent, 'Escape');
    const alias = join(root, 'Alias');
    mkdirSync(child, { recursive: true });
    mkdirSync(similar);
    symlinkSync(similar, escape, process.platform === 'win32' ? 'junction' : 'dir');
    symlinkSync(child, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const route = (id: string, path: string, createdAt = 10): FolderRoute => ({ id, path, createdAt, status: 'pending' });
    const base = [route('parent', parent), route('child', child, 20), route('missing', join(root, 'Missing'))];
    const { folders, checks } = inspectFolders(base);
    expect(checks).toContainEqual({ id: 'missing', status: 'missing' });
    expect(resolveFolder(folders, parent, 20)).toBe('parent');
    expect(resolveFolder(folders, child, 20)).toBe('child');
    expect(resolveFolder(folders, child, 19)).toBeUndefined();
    expect(resolveFolder(folders, similar, 20)).toBeUndefined();
    expect(resolveFolder(folders, escape, 20)).toBeUndefined();
    expect(resolveFolder(folders, undefined, 20)).toBeUndefined();
    const conflict = inspectFolders([...base, route('alias', alias)]);
    expect(conflict.checks).toEqual(expect.arrayContaining([
      { id: 'child', status: 'conflict' }, { id: 'alias', status: 'conflict' },
    ]));
    expect(resolveFolder(conflict.folders, child, 20)).toBeUndefined();
    expect(resolveFolder(conflict.folders, parent, 20)).toBe('parent');
  } finally {
    const child = relative(temp, resolve(root));
    if (child.startsWith('reno-route-') && !isAbsolute(child)) rmSync(root, { recursive: true, force: true });
  }
});
