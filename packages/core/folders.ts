import { z } from 'zod';

export const confirmedFolderStatus = z.enum(['linked', 'missing', 'conflict']);
export const folderRoute = z.object({
  id: z.string().min(1).max(100), path: z.string().min(1).max(1200),
  createdAt: z.number().int().positive(), status: z.enum(['pending', 'linked', 'missing', 'conflict']),
});
export type FolderRoute = z.infer<typeof folderRoute>;
export type FolderStatus = FolderRoute['status'];
export const folderCheck = z.object({ id: folderRoute.shape.id, status: confirmedFolderStatus });
export type FolderCheck = z.infer<typeof folderCheck>;

export function normalizeFolderPath(input: string) {
  const raw = input.trim();
  const path = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  if (!path || path.length > 1200 || Array.from(path).some((character) => character.charCodeAt(0) < 32)) return;
  const windows = /^[a-z]:[\\/]/i.test(path);
  if (!windows && (!path.startsWith('/') || path.startsWith('//'))) return;
  const separator = windows ? '\\' : '/';
  const body = windows ? path.replaceAll('/', '\\').slice(3) : path.slice(1);
  const segments: string[] = [];
  for (const part of body.split(separator)) {
    if (!part || part === '.') continue;
    if (part === '..') return;
    if (windows && /[:*?"<>|]|[ .]$/.test(part)) return;
    segments.push(part);
  }
  const canonical = (windows ? path.slice(0, 2) + separator : '/') + segments.join(separator);
  return { path: canonical, pathKey: windows ? canonical.toLowerCase() : canonical };
}
