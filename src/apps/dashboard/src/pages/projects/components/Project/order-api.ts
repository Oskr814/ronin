import { client, ok } from '@apps/dashboard/src/api.js';
import type { PickedRun } from '@apps/dashboard/src/lib/run-pick.js';
import type { PageIssue, Wait } from './model.js';

// Delegating several of a project's issues at once (#1146), and the order
// they're done in: what the page asks the API.

export interface Left {
  item: string;
  key: string;
  why: string;
}

const api = client.api.projects[':n'];
const param = (id: string) => ({ n: id.replace('project:', '') });
// As the page shows them: what changed since then stays out.
const seen = (issues: PageIssue[]) => issues.map((i) => ({ item: i.item, state: i.state, assignee: i.assignee }));
const inRepo = (repo: string) => (repo ? { repo } : {});

export const checkIssues = (id: string, issues: PageIssue[], repo: string): Promise<{ changed: Left[]; repos: string[]; repo?: string }> =>
  ok(api.check.$post({ param: param(id), json: { items: seen(issues), ...inRepo(repo) } }));

export const delegateIssues = (
  id: string,
  issues: PageIssue[],
  asked: { repo: string; base?: string; run: PickedRun | null; text: string; said: string },
): Promise<{ done: number; failed: Left[] }> =>
  ok(
    api.delegate.$post({
      param: param(id),
      json: {
        items: seen(issues),
        ...inRepo(asked.repo),
        ...(asked.base ? { base: asked.base } : {}),
        ...(asked.run ? { run: asked.run } : {}),
        text: asked.text,
        said: asked.said,
      },
    }),
  );

export const orderAgain = (id: string) => ok(api.retry.$post({ param: param(id), json: {} }));
export const startAnyway = (id: string, items: string[]) => ok(api.start.$post({ param: param(id), json: { items } }));

export interface Found {
  item: string;
  waits: Wait[];
}

const EVERY_MS = 1500;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

// The order before delegating: asked for, and read until it's known. If the
// same ones are delegated, it's theirs already.
export async function readOrder(id: string, issues: PageIssue[], repo: string, said: string, signal: AbortSignal): Promise<Found[]> {
  const { number } = await ok(api.orders.$post({ param: param(id), json: { items: seen(issues), ...inRepo(repo), said } }));
  for (;;) {
    await pause(EVERY_MS);
    signal.throwIfAborted();
    const read = await ok(api.orders[':g{[0-9]+}'].$get({ param: { ...param(id), g: String(number) } }));
    if (read.state === 'failed') throw new Error(read.error ?? 'no hubo respuesta');
    if (read.state === 'ready') return read.waits;
  }
}
