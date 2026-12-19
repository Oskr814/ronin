import { expect, it } from 'vitest';
import type { TaskView } from '../contract/issues.js';
import type { IssuesHarness } from './issues.js';

// A work's tasks as its child works (#1002, capabilities.subWorks), in the
// issues contract's battery.
export function describeSubWorks(h: () => IssuesHarness): void {
  const task = (position: number, title: string, state: TaskView['state'] = 'pending'): TaskView => ({
    position,
    title,
    state,
    change: null,
    key: `t-${position}`,
    body: `Lo que hace la ${position}`,
    dependsOn: position > 1 ? [1] : [],
  });

  it('con el detalle de cada tarea, hace un trabajo hijo de cada una, una vez, que dice de cuál depende', async (ctx) => {
    const issues = h().integration;
    if (!issues.capabilities.subWorks) return ctx.skip();
    if (!issues.reflectTasks || !h().world.subWorks) throw new Error('con subWorks, hace falta reflectTasks y el harness tiene que dar subWorks');
    const ref = await h().world.createWork({ title: 'Con slices' });
    const tasks = [task(1, 'La tabla'), task(2, 'La pantalla')];

    await issues.reflectTasks(ref, tasks);
    await issues.reflectTasks(ref, tasks);

    const children = await h().world.subWorks!(ref);
    expect(children.map((c) => [c.title, c.status])).toEqual([
      ['La tabla', 'open'],
      ['La pantalla', 'open'],
    ]);
    expect(children[0]!.body).toContain('Lo que hace la 1');
    // As the tracker names the first in a description: #N in GitHub Issues, its key elsewhere.
    const first = children[0]!.key;
    expect(children[1]!.body).toContain(`Depende de ${first.includes('#') ? `#${first.split('#')[1]}` : first}`);
  });

  it('devuelve el hijo de cada tarea con su clave, la misma cada vez', async (ctx) => {
    const issues = h().integration;
    if (!issues.capabilities.subWorks) return ctx.skip();
    const ref = await h().world.createWork({ title: 'Con slices' });
    const tasks = [task(1, 'La tabla'), task(2, 'La pantalla')];

    const made = await issues.reflectTasks!(ref, tasks);
    const again = await issues.reflectTasks!(ref, tasks);

    const children = await h().world.subWorks!(ref);
    expect(made?.map((m) => [m.task, m.key, m.ref.kind])).toEqual([
      ['t-1', children[0]!.key, 'work'],
      ['t-2', children[1]!.key, 'work'],
    ]);
    expect(again).toEqual(made);
  });

  it('con una sola tarea no hace ningún hijo ni cambia la descripción', async (ctx) => {
    const issues = h().integration;
    if (!issues.capabilities.subWorks) return ctx.skip();
    const ref = await h().world.createWork({ title: 'De una sola slice' });
    const before = await issues.get(ref);

    const made = await issues.reflectTasks!(ref, [task(1, 'La tabla')]);

    expect(made).toEqual([]);
    expect(await h().world.subWorks!(ref)).toEqual([]);
    expect((await issues.get(ref)).body).toBe(before.body);
  });

  it('cierra el hijo de una tarea mergeada como hecho, y el de una que ya no está, sin hacerlo', async (ctx) => {
    const issues = h().integration;
    if (!issues.capabilities.subWorks) return ctx.skip();
    const ref = await h().world.createWork({ title: 'Con slices' });
    await issues.reflectTasks!(ref, [task(1, 'La tabla'), task(2, 'La pantalla')]);

    await issues.reflectTasks!(ref, [task(1, 'La tabla con su índice', 'merged')]);

    const children = await h().world.subWorks!(ref);
    expect(children.map((c) => [c.title, c.status, c.closedReason])).toEqual([
      ['La tabla con su índice', 'closed', 'completed'],
      ['La pantalla', 'closed', 'not_planned'],
    ]);
  });
}
