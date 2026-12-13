import { expect, it } from 'vitest';
import { sameIdentity } from '../contract/common.js';
import type { IssuesIntegration } from '../contract/issues.js';
import { expectIntegrationError } from './common.js';
import type { IssuesHarness } from './issues.js';

// What the core reads of a work besides its state (#970): who opened it and
// when, a work by its number where the tracker numbers them, and the ones
// closed lately with what closed them. Part of the issues battery (issues.ts).

export function describeIssuesReads(h: () => IssuesHarness): void {
  const issues = (): IssuesIntegration => h().integration;

  it('dice quién abrió un trabajo y cuándo', async () => {
    const made = await issues().create({ title: 'Con autor', body: '', project: h().project }, 'k-author');

    const work = await issues().get(made.ref);

    expect(work.createdAt).toBeInstanceOf(Date);
    expect(work.createdAt.getTime()).toBeLessThanOrEqual(work.updatedAt.getTime());
    expect(work.author).not.toBeNull();
    if (issues().actor.identity) expect(sameIdentity(work.author, issues().actor.identity)).toBe(true);
  });

  it('con workRef, la ref por su número es la del trabajo', async (ctx) => {
    const workRef = issues().workRef?.bind(issues());
    if (!workRef) return ctx.skip();

    const made = await issues().create({ title: 'Por número', body: '', project: h().project }, 'k-number');
    const number = Number(/(\d+)$/.exec(made.key)![1]);

    const work = await issues().get(workRef(h().project, number));

    expect(work.key).toBe(made.key);
    await expectIntegrationError(issues().get(workRef(h().project, 9_999)), 'not_found');
  });

  it('con closedWorks, lista los cerrados, el último que cambió primero, sin los abiertos', async (ctx) => {
    const closedWorks = issues().closedWorks?.bind(issues());
    if (!closedWorks) return ctx.skip();

    const a = await h().world.createWork({ title: 'A' });
    const b = await h().world.createWork({ title: 'B' });
    await h().world.createWork({ title: 'Abierto' });
    await h().world.closeWork(a);
    await h().world.closeWork(b);

    const closed = await closedWorks({ project: h().project });

    expect(closed.map((w) => [w.title, w.status, w.closedBy])).toEqual([
      ['B', 'closed', null],
      ['A', 'closed', null],
    ]);
  });
}
