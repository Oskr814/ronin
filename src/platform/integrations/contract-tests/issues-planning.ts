import { beforeEach, expect, it } from 'vitest';
import type { IssuesIntegration } from '../contract/issues.js';
import type { IssuesHarness } from './issues.js';

// The battery's part of a tracker that plans its works (capabilities.planning:
// Linear's projects and cycles), run by issues.ts.

export function describePlanning(harness: () => IssuesHarness): void {
  let h: IssuesHarness;
  let issues: IssuesIntegration;

  beforeEach(() => {
    h = harness();
    issues = h.integration;
  });

    it('con planificación, crea un proyecto una vez por clave, y un trabajo en él y en un ciclo, que se mueve a otro', async (ctx) => {
      if (!issues.planning || !issues.createProject || !issues.setCycle) return ctx.skip();
      if (!h.world.planned) throw new Error('con planning, el harness tiene que dar planned');
      const before = await issues.planning();
      const [current, next] = before.cycles;

      const project = await issues.createProject(
        { name: 'Cupones', description: 'Descuentos por código', content: 'La página', leadId: before.people[0]!.id },
        'proyecto-1',
      );
      const again = await issues.createProject({ name: 'Cupones', description: 'Descuentos por código', content: 'La página' }, 'proyecto-1');
      const work = await issues.create(
        { title: 'La tabla', body: 'Del proyecto', project: h.project, projectId: project.id, cycleId: current!.id },
        'en-proyecto',
      );
      await issues.setCycle(work.ref, next!.id);
      await issues.setCycle(work.ref, next!.id);

      expect(again.id).toBe(project.id);
      const after = await issues.planning();
      expect(after.projects.filter((p) => p.id === project.id)).toEqual([
        expect.objectContaining({ name: 'Cupones', description: 'Descuentos por código', lead: before.people[0]!.name }),
      ]);
      expect(current!.current).toBe(true);
      expect(await h.world.planned(work.ref)).toEqual({ projectId: project.id, cycleId: next!.id });
    });

    it('con planificación, dice dónde está cada trabajo y trae el ciclo en curso con los suyos', async (ctx) => {
      if (!issues.planning || !issues.createProject || !issues.currentCycle || !issues.plannedWorks) return ctx.skip();
      const [current, next] = (await issues.planning()).cycles;
      const project = await issues.createProject({ name: 'Cupones', description: 'Descuentos', content: 'La página' }, 'proyecto-ciclo');
      const now = await issues.create({ title: 'La tabla', body: '', project: h.project, projectId: project.id, cycleId: current!.id }, 'ciclo-1');
      const later = await issues.create({ title: 'La pantalla', body: '', project: h.project, cycleId: next!.id }, 'ciclo-2');
      const loose = await issues.create({ title: 'Suelto', body: '', project: h.project }, 'ciclo-3');
      await issues.reflectState(now.ref, { state: 'done', blocked: false });

      const cycle = await issues.currentCycle();
      const planned = await issues.plannedWorks([later.key, loose.key, `${loose.key}9999`]);

      expect(cycle).toMatchObject({ number: current!.number, startsAt: current!.startsAt, endsAt: current!.endsAt });
      expect(cycle!.works).toEqual([
        expect.objectContaining({
          id: now.key,
          title: 'La tabla',
          project: { id: project.id, name: 'Cupones' },
          state: expect.objectContaining({ type: 'completed' }),
        }),
      ]);
      expect([cycle!.scopeHistory.at(-1), cycle!.doneHistory.at(-1)]).toEqual([1, 1]);
      expect(planned.map((w) => [w.id, w.cycle?.number, w.cycle?.current]).sort()).toEqual(
        [
          [later.key, next!.number, false],
          [loose.key, undefined, undefined],
        ].sort(),
      );
      expect(await issues.plannedWorks([])).toEqual([]);
    });
}
