import { inScope, type Item, S } from '../state.js';

// What the sidebar lists while nothing is searched nor filtered by what
// runs: ronin's issues and the one open on the page; by a cycle or a
// project of Linear, every open issue of it (#100).
export function isListed(item: Item): boolean {
  if (item.kind !== 'issue') return false;
  if (S.scope === 'cycle' || S.project) return Boolean(inScope(item));

  return Boolean(item.listed) || S.sel === item.id;
}

// The trackers' projects (#954): they're in neither a cycle nor a project of Linear.
export const listedProjects = () => (S.project || S.scope === 'cycle' ? [] : (S.snap?.projects ?? []));
