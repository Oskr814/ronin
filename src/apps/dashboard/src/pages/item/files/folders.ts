// The files by folder, each folder where its first file is in the PR: the
// tree on the left draws them so, and the diffs go in the same order, so
// that the next file in one is the next one in the other.
export function byFolder<T extends { path: string }>(files: T[]): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const file of files) {
    const dir = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
    if (!groups.has(dir)) groups.set(dir, []);
    groups.get(dir)!.push(file);
  }

  return [...groups];
}

export const inFolderOrder = <T extends { path: string }>(files: T[]): T[] => byFolder(files).flatMap(([, list]) => list);
