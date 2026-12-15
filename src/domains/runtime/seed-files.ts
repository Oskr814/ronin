// The files that define an app's base data (seeds, migrations): what the
// preview's seed catalog (domains/previews/seed-catalog.ts) and the copy of
// its data (app/snapshot.ts) are keyed by.

// Without `seedPaths` in the manifest: every tracked file under a seeds,
// migrations, dumps or fixtures directory, or whose name says seed. Too
// much only costs an extra catalog now and then; too little would keep a
// stale one.
const CONVENTION_RE = /(^|\/)(seeds?|migrations?|dumps?|fixtures?)\/|(^|\/)[^/]*seed[^/]*$/i;

export interface TreeEntry {
  path: string;
  blob: string;
}

// `git ls-tree -r` lines ("<mode> <type> <object>\t<path>") → the files
// that define the base data.
export function seedEntries(lsTree: string, seedPaths?: string[]): TreeEntry[] {
  const prefixes = seedPaths?.map((p) => p.replace(/^\.?\/+|\/+$/g, ''));
  const wanted = (path: string) => (prefixes ? prefixes.some((p) => path === p || path.startsWith(`${p}/`)) : CONVENTION_RE.test(path));
  return lsTree.split('\n').flatMap((line) => {
    const tab = line.indexOf('\t');
    if (tab < 0) return [];
    const path = line.slice(tab + 1);
    const [, type, blob] = line.slice(0, tab).split(' ');
    return type === 'blob' && wanted(path) ? [{ path, blob }] : [];
  });
}
