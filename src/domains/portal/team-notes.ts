import type { PatchScope } from './types.js';
const CONTAINERS = new Set(['apps', 'packages', 'services', 'libs', 'modules']);

export function areaOf(path: string): string {
  const parts = path.split('/');
  if (parts.length === 1) return '(raíz)';
  return CONTAINERS.has(parts[0]) && parts.length > 2 ? parts[1] : parts[0];
}

export function patchScope(patch: string): PatchScope {
  const files: PatchScope['files'] = [];
  let current: PatchScope['files'][number] | undefined;
  for (const l of patch.split('\n')) {
    const header = /^diff --git a\/(.+?) b\/(.+)$/.exec(l);
    if (header) {
      current = { path: header[2], add: 0, del: 0 };
      files.push(current);
    } else if (current && l.startsWith('+') && !l.startsWith('+++')) current.add++;
    else if (current && l.startsWith('-') && !l.startsWith('---')) current.del++;
  }
  return {
    files,
    areas: [...new Set(files.map((f) => areaOf(f.path)))],
    add: files.reduce((s, f) => s + f.add, 0),
    del: files.reduce((s, f) => s + f.del, 0),
  };
}
