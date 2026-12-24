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
    const ref = await h().world.createWork({ title: 'Con partes' });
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
    const ref = await h().world.createWork({ title: 'Con partes' });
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

  // Who's assigned comes from the work itself, as each tracker knows them.
  it('asigna cada hijo nuevo, y no vuelve a asignar el que ya estaba', async (ctx) => {
    const { integration: issues, world } = h();
    const who = issues.actor.identity;
    // GitHub Issues assigns ronin's own account, and only to the work.
    if (!issues.capabilities.subWorks || !issues.capabilities.customStates || !who) return ctx.skip();
    const ref = await world.createWork({ title: 'Con partes' });
    const tasks = [task(1, 'La tabla'), task(2, 'La pantalla')];
    const made = (await issues.reflectTasks!(ref, tasks, { assignee: who }))!;
    const before = await world.subWorks!(ref);
    await issues.assign(made[0]!.ref, null);

    await issues.reflectTasks!(ref, tasks, { assignee: who });

    const after = await world.subWorks!(ref);
    expect(before.map((c) => c.assignee?.id)).toEqual([who.id, who.id]);
    expect(after.map((c) => c.assignee?.id ?? null)).toEqual([null, who.id]);
  });

  it('con una sola tarea no hace ningún hijo ni cambia la descripción', async (ctx) => {
    const issues = h().integration;
    if (!issues.capabilities.subWorks) return ctx.skip();
    const ref = await h().world.createWork({ title: 'De una sola parte' });
    const before = await issues.get(ref);

    const made = await issues.reflectTasks!(ref, [task(1, 'La tabla')]);

    expect(made).toEqual([]);
    expect(await h().world.subWorks!(ref)).toEqual([]);
    expect((await issues.get(ref)).body).toBe(before.body);
  });

  // A part added or removed in the middle of the plan (#1241): each child is its task's, whatever its number.
  it('con una tarea agregada en medio y otra quitada, cada hijo sigue siendo el de su tarea', async (ctx) => {
    const issues = h().integration;
    if (!issues.capabilities.subWorks) return ctx.skip();
    const ref = await h().world.createWork({ title: 'Con partes' });
    const [table, screen, mail] = [task(1, 'La tabla'), task(2, 'La pantalla'), task(3, 'El correo')];
    const made = await issues.reflectTasks!(ref, [table!, screen!, mail!]);
    const filter: TaskView = { ...task(2, 'El filtro'), key: 't-nueva' };

    const added = await issues.reflectTasks!(ref, [table!, filter, { ...screen!, position: 3 }, { ...mail!, position: 4, dependsOn: [3] }]);
    const removed = await issues.reflectTasks!(ref, [table!, filter, { ...mail!, position: 3, dependsOn: [2] }]);

    const keyOf = (refs: typeof made, key: string) => refs!.find((r) => r.task === key)?.key;
    for (const key of ['t-1', 't-2', 't-3']) expect(keyOf(added, key)).toBe(keyOf(made, key));
    expect(keyOf(removed, 't-3')).toBe(keyOf(made, 't-3'));
    const children = await h().world.subWorks!(ref);
    expect(Object.fromEntries(children.map((c) => [c.title, [c.status, c.closedReason ?? null]]))).toEqual({
      'La tabla': ['open', null],
      'El filtro': ['open', null],
      'La pantalla': ['closed', 'not_planned'],
      'El correo': ['open', null],
    });
    const needed = keyOf(added, 't-nueva')!;
    expect(children.find((c) => c.title === 'El correo')!.body).toContain(`Depende de ${needed.includes('#') ? `#${needed.split('#')[1]}` : needed}`);
  });

  it('cierra el hijo de una tarea mergeada como hecho, y el de una que ya no está, sin hacerlo', async (ctx) => {
    const issues = h().integration;
    if (!issues.capabilities.subWorks) return ctx.skip();
    const ref = await h().world.createWork({ title: 'Con partes' });
    await issues.reflectTasks!(ref, [task(1, 'La tabla'), task(2, 'La pantalla')]);

    await issues.reflectTasks!(ref, [task(1, 'La tabla con su índice', 'merged')]);

    const children = await h().world.subWorks!(ref);
    expect(children.map((c) => [c.title, c.status, c.closedReason])).toEqual([
      ['La tabla con su índice', 'closed', 'completed'],
      ['La pantalla', 'closed', 'not_planned'],
    ]);
  });
}
