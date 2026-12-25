import { useQuery } from '@tanstack/react-query';
import { client, ok } from '@apps/dashboard/src/api.js';

// The repository's files at a commit (#1146): all their paths, and one whole.
// A commit never changes, so what was read stays.

export type WholeText = { text: string } | { text: null; why: 'binary' | 'large' };

const param = (repo: string) => {
  const [owner, name] = repo.split('/');

  return { owner: owner!, name: name! };
};
const files = client.api.repos[':owner'][':name'].files;

export const useRepoPaths = (repo: string, sha: string) =>
  useQuery({
    queryKey: ['repo-paths', repo, sha],
    queryFn: async () => (await ok(files.$get({ param: param(repo), query: { sha } }))) as { paths: string[]; more: boolean },
    staleTime: Infinity,
    retry: false,
  });

export const useRepoFile = (repo: string, sha: string, path: string) =>
  useQuery({
    queryKey: ['repo-file', repo, sha, path],
    queryFn: async () => (await ok(files.content.$get({ param: param(repo), query: { sha, path } }))) as WholeText,
    staleTime: Infinity,
    retry: false,
  });

export interface Folder {
  name: string;
  path: string;
  folders: Folder[];
  files: string[];
}

// The paths as folders, folders first; one with a single folder inside goes with it: «src/apps».
export function foldersOf(paths: string[]): Folder {
  const root: Folder = { name: '', path: '', folders: [], files: [] };
  const known = new Map<string, Folder>([['', root]]);
  const folder = (path: string): Folder => {
    const seen = known.get(path);
    if (seen) return seen;

    const cut = path.lastIndexOf('/');
    const made: Folder = { name: path.slice(cut + 1), path, folders: [], files: [] };
    known.set(path, made);
    folder(cut < 0 ? '' : path.slice(0, cut)).folders.push(made);

    return made;
  };
  for (const p of paths) folder(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '').files.push(p);

  const tidy = (f: Folder): Folder => {
    let one = f;
    while (one.path && !one.files.length && one.folders.length === 1) one = { ...one.folders[0]!, name: `${one.name}/${one.folders[0]!.name}` };

    return { ...one, folders: one.folders.map(tidy).sort((a, b) => a.name.localeCompare(b.name)), files: [...one.files].sort((a, b) => a.localeCompare(b)) };
  };

  return tidy(root);
}
