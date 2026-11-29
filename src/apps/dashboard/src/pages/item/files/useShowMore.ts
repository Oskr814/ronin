import { client, ok } from '@apps/dashboard/src/api.js';
import { itemParam } from '@apps/dashboard/src/pages/item/model.js';
import type { Content } from './types.js';

// The files read whole for "show more lines", by item and path, at the head they were read at.
export const contents = new Map<string, Content>();

// A new head: the files read before are another version.
export function dropOldContents(key: string, data: { headSha: string } | undefined) {
  for (const [k, c] of contents) if (k.startsWith(`${key}|`) && c.sha && data && c.sha !== data.headSha) contents.delete(k);
}

export const contentState = (c: Content | undefined) => (c ? `${c.lines ? c.lines.length : '-'}:${c.loading ? 1 : 0}:${c.error ?? ''}` : '');

type Exp = Record<string, Record<string, number>>;

// "Show more lines": the file at the PR's head is read the first time, then
// each click opens MORE_LINES more.
export function useShowMore(key: string, exp: Exp, setExp: (e: Exp) => void, redraw: () => void, failed: (e: unknown) => boolean) {
  return async (path: string, at: string, more: number) => {
    const opened = { ...exp, [path]: { ...exp[path], [at]: (exp[path]?.[at] ?? 0) + more } };
    setExp(opened);
    const ck = `${key}|${path}`;
    const content = contents.get(ck) ?? {};
    contents.set(ck, content);
    if (content.lines || content.loading) return;
    content.loading = true;
    content.error = null;
    redraw();
    try {
      const got = (await ok(client.api.items[':id'].files.content.$get({ param: itemParam(key), query: { path } }))) as { sha: string; text: string };
      content.sha = got.sha;
      content.lines = got.text.split('\n');
      if (content.lines[content.lines.length - 1] === '') content.lines.pop();
    } catch (e) {
      if (failed(e)) return;
      content.error = (e as Error).message;
      setExp({ ...opened, [path]: { ...opened[path], [at]: opened[path][at] - more } });
    } finally {
      content.loading = false;
    }
    redraw();
  };
}
